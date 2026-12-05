import { Logger } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { LINE_PUSH_URL, LINE_REPLY_URL } from './support-provider-client';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * S4 (plan 2026-09-27 §5.5, §5.8, §13): support-inbox hardening.
 *
 * G1 index bootstrap, G2 exhaustive provider routing (in_app never reaches a
 * paid provider), G3 link guards, T9 claim-first staff send, expand-only
 * fields, and the paged list/thread behind `paged=1`.
 */

const LINE_SECRET = 'line-secret';
const FB_SECRET = 'fb-secret';
const THREAD_INDEX_COUNT = 5;
// Production port: v2's channel-usage index `(channel, direction, createdAt)`
// is left out with the channel-usage card it served.
const MESSAGE_INDEX_COUNT = 2;

type Row = Record<string, unknown>;

describe('SupportInboxService hardening (S4)', () => {
  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_SECRET = LINE_SECRET;
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'line-token';
    process.env.FACEBOOK_MESSENGER_APP_SECRET = FB_SECRET;
    process.env.FACEBOOK_PAGE_ACCESS_TOKEN = 'page-token';
  });

  afterEach(() => {
    delete process.env.LINE_MESSAGING_CHANNEL_SECRET;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    delete process.env.FACEBOOK_MESSENGER_APP_SECRET;
    delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
    jest.restoreAllMocks();
  });

  describe('G2 — provider router', () => {
    it('refuses a staff reply to an in_app thread with 409 IN_APP_DISABLED and never calls a provider', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'in_app' });
      const post = jest.fn(async () => ({ ok: true, status: 200 }));
      const pushLineText = jest.fn(async () => undefined);
      const sendMessengerText = jest.fn(async () => undefined);

      await expect(
        fake.service.sendReply(
          String(thread._id),
          'hello',
          { id: 'admin-1' },
          { post, providers: { pushLineText, sendMessengerText } },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'IN_APP_DISABLED' },
      });
      expect(post).not.toHaveBeenCalled();
      expect(pushLineText).not.toHaveBeenCalled();
      expect(sendMessengerText).not.toHaveBeenCalled();
      expect(
        fake.messages.filter((row) => row.direction === 'outbound'),
      ).toEqual([]);
    });

    it('stamps delivery_kind per channel on the outbound row', async () => {
      const fake = makeFakes();
      const line = fake.seedThread({ channel: 'line_oa' });
      const messenger = fake.seedThread({
        channel: 'messenger',
        last_inbound_at: new Date(),
      });
      const post = jest.fn(async () => ({ ok: true, status: 200 }));

      await fake.service.sendReply(
        String(line._id),
        'a',
        { id: 'admin-1' },
        {
          post,
        },
      );
      await fake.service.sendReply(
        String(messenger._id),
        'b',
        { id: 'admin-1' },
        { post },
      );

      expect(
        fake.messages.map((row) => [row.channel, row.delivery_kind]),
      ).toEqual([
        ['line_oa', 'line_push'],
        ['messenger', 'messenger_send'],
      ]);
      expect(fake.messages.every((row) => row.delivery_state === 'sent')).toBe(
        true,
      );
    });
  });

  describe('T9 — claim-first staff send', () => {
    it('makes exactly one provider call for a duplicate client_request_id', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = jest.fn(async (_url: string, _init?: unknown) => ({
        ok: true,
        status: 200,
      }));
      const clientRequestId = randomUUID();

      const first = await fake.service.sendReply(
        String(thread._id),
        'สวัสดี',
        { id: 'admin-1' },
        { post, clientRequestId },
      );
      const second = await fake.service.sendReply(
        String(thread._id),
        'สวัสดี',
        { id: 'admin-1' },
        { post, clientRequestId },
      );

      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[0]).toBe(LINE_PUSH_URL);
      expect(first).toMatchObject({
        ok: true,
        duplicate: false,
        deliveryState: 'sent',
      });
      expect(second).toMatchObject({
        ok: true,
        duplicate: true,
        deliveryState: 'sent',
        messageId: first.messageId,
        providerMessageId: `out:${String(thread._id)}:${clientRequestId}`,
      });
      expect(fake.messages).toHaveLength(1);
    });

    it('refuses a reused client_request_id with a different body (409 IDEMPOTENCY_KEY_REUSED)', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = jest.fn(async () => ({ ok: true, status: 200 }));
      const clientRequestId = randomUUID();

      await fake.service.sendReply(
        String(thread._id),
        'one',
        { id: 'a' },
        {
          post,
          clientRequestId,
        },
      );
      await expect(
        fake.service.sendReply(
          String(thread._id),
          'two',
          { id: 'a' },
          {
            post,
            clientRequestId,
          },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
      expect(post).toHaveBeenCalledTimes(1);
    });

    it('returns an in-flight (pending) claim without a second provider call', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const clientRequestId = randomUUID();
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'line_oa',
        direction: 'outbound',
        provider_message_id: `out:${String(thread._id)}:${clientRequestId}`,
        body: 'hi',
        delivery_state: 'pending',
      });
      const post = jest.fn(async () => ({ ok: true, status: 200 }));

      const result = await fake.service.sendReply(
        String(thread._id),
        'hi',
        { id: 'admin-1' },
        { post, clientRequestId },
      );

      expect(post).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        duplicate: true,
        deliveryState: 'pending',
      });
    });

    it('marks a failed provider call failed, hides it from the legacy thread view, and lets the same key retry', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const clientRequestId = randomUUID();
      const failing = jest.fn(async () => ({ ok: false, status: 500 }));

      await expect(
        fake.service.sendReply(
          String(thread._id),
          'retry me',
          { id: 'a' },
          {
            post: failing,
            clientRequestId,
          },
        ),
      ).rejects.toThrow('LINE Push failed.');
      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.delivery_state).toBe('failed');
      expect(fake.threads[0]?.status).toBe('open');

      const legacy = await fake.service.getThread(String(thread._id));
      expect(legacy.messages).toEqual([]);
      const paged = await fake.service.getThreadPaged(String(thread._id), {});
      expect(paged.messages.map((row) => row.deliveryState)).toEqual([
        'failed',
      ]);

      const ok = jest.fn(async () => ({ ok: true, status: 200 }));
      const retried = await fake.service.sendReply(
        String(thread._id),
        'retry me',
        { id: 'a' },
        { post: ok, clientRequestId },
      );
      expect(ok).toHaveBeenCalledTimes(1);
      expect(retried).toMatchObject({
        duplicate: false,
        deliveryState: 'sent',
      });
      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.delivery_state).toBe('sent');
      expect(fake.threads[0]?.status).toBe('waiting_customer');
    });

    it('keeps the Messenger 24-hour refusal before any row is written', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({
        channel: 'messenger',
        last_inbound_at: new Date(Date.now() - 25 * 60 * 60 * 1000),
      });
      const post = jest.fn(async () => ({ ok: true, status: 200 }));

      await expect(
        fake.service.sendReply(
          String(thread._id),
          'late',
          { id: 'a' },
          {
            post,
            clientRequestId: randomUUID(),
          },
        ),
      ).rejects.toThrow('Messenger 24-hour window has closed.');
      expect(post).not.toHaveBeenCalled();
      expect(fake.messages).toEqual([]);
    });

    // Stress finding: the reply wrote its state from the document it read
    // before the provider call, so a member message that landed during the
    // LINE push was overwritten to `waiting_customer` and fell out of the
    // unanswered queue, and `last_message_at` could move backwards.
    it('keeps the thread in the queue when the member writes again while the reply is in flight', async () => {
      const fake = makeFakes();
      const readAt = new Date(Date.now() - 60_000);
      const thread = fake.seedThread({
        channel: 'line_oa',
        status: 'open',
        last_inbound_at: readAt,
        last_message_at: readAt,
      });
      const followUpAt = new Date(Date.now() + 5_000);
      const pushLineText = jest.fn(async () => {
        // The member's follow-up is stored while LINE is still answering.
        Object.assign(fake.threads[0] as Row, {
          status: 'open',
          last_inbound_at: followUpAt,
          last_message_at: followUpAt,
        });
      });

      const sent = await fake.service.sendReply(
        String(thread._id),
        'we are on it',
        { id: 'a' },
        {
          clientRequestId: randomUUID(),
          providers: { pushLineText, sendMessengerText: jest.fn() },
        },
      );

      expect(sent.deliveryState).toBe('sent');
      expect(fake.threads[0]?.status).toBe('open');
      expect(fake.threads[0]?.last_message_at).toEqual(followUpAt);
    });

    // Stress finding: an in-app claim is invisible while `pending`. If it
    // keeps its claim time, a member message written meanwhile is polled
    // first, the app's `after` cursor passes the claim, and the reply — once
    // `sent` — sits behind the cursor and is never polled (and is counted
    // read by the next mark-read).
    it('stamps an in-app reply with the moment it becomes visible, after anything written while it was pending', async () => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
      // Only Date is faked, so every await still runs.
      jest.useFakeTimers({
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'queueMicrotask',
        ],
      });
      const claimAt = new Date('2026-09-27T03:00:00.000Z');
      jest.setSystemTime(claimAt);
      try {
        const fake = makeFakes();
        const member = new Types.ObjectId();
        const thread = fake.seedThread({
          channel: 'in_app',
          channel_user_id: member.toHexString(),
          gogocash_user_id: member,
        });
        let memberRow: Row | undefined;
        fake.hooks.afterOutboundCreate = () => {
          // The claim row exists (pending, invisible). The member writes and
          // the app polls that message before the claim is marked sent.
          jest.setSystemTime(claimAt.getTime() + 10);
          memberRow = fake.seedMessage({
            thread_id: thread._id,
            channel: 'in_app',
            provider_message_id: `in_app:${member.toHexString()}:${randomUUID()}`,
            direction: 'inbound',
            body: 'written while the reply was pending',
            createdAt: new Date(),
          });
          jest.setSystemTime(claimAt.getTime() + 20);
        };

        await fake.service.sendReply(
          String(thread._id),
          'answer',
          { id: 'a' },
          {
            clientRequestId: randomUUID(),
          },
        );

        const reply = fake.messages.find((row) => row.body === 'answer') as Row;
        expect(reply.delivery_state).toBe('sent');
        // Newer than every message the member could already have polled.
        const replyAt = reply.createdAt as Date;
        const memberAt = (memberRow as Row).createdAt as Date;
        expect(replyAt.getTime()).toBeGreaterThan(memberAt.getTime());
      } finally {
        jest.useRealTimers();
        delete process.env.SUPPORT_CHAT_ENABLED;
      }
    });

    it('keeps a LINE reply at its claim time (only in-app rows are polled by the member)', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa', status: 'open' });
      let claimedAt: Date | undefined;
      fake.hooks.afterOutboundCreate = () => {
        claimedAt = fake.messages[fake.messages.length - 1]?.createdAt as Date;
      };
      const pushLineText = jest.fn(
        () => new Promise<void>((resolve) => setTimeout(resolve, 15)),
      );
      await fake.service.sendReply(
        String(thread._id),
        'line answer',
        { id: 'a' },
        {
          clientRequestId: randomUUID(),
          providers: { pushLineText, sendMessengerText: jest.fn() },
        },
      );
      const reply = fake.messages.find((row) => row.body === 'line answer');
      expect(reply?.delivery_state).toBe('sent');
      expect(claimedAt).toBeInstanceOf(Date);
      expect(reply?.createdAt).toEqual(claimedAt);
    });

    it('still moves an untouched thread to waiting_customer after the reply', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa', status: 'open' });
      await fake.service.sendReply(
        String(thread._id),
        'done',
        { id: 'a' },
        {
          clientRequestId: randomUUID(),
          providers: { pushLineText: jest.fn(), sendMessengerText: jest.fn() },
        },
      );
      expect(fake.threads[0]?.status).toBe('waiting_customer');
    });
  });

  describe('G3 — link guards', () => {
    it('refuses to link an in_app thread (409 THREAD_LINK_FORBIDDEN)', async () => {
      const userId = new Types.ObjectId();
      const fake = makeFakes({ users: [{ _id: userId }] });
      const thread = fake.seedThread({ channel: 'in_app' });

      await expect(
        fake.service.linkThread(String(thread._id), String(userId)),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'THREAD_LINK_FORBIDDEN' },
      });
      expect(fake.threads[0]?.gogocash_user_id).toBeNull();
    });

    it('refuses to relink an already-linked thread (409 THREAD_ALREADY_LINKED)', async () => {
      const original = new Types.ObjectId();
      const other = new Types.ObjectId();
      const fake = makeFakes({ users: [{ _id: other }] });
      const thread = fake.seedThread({
        channel: 'line_oa',
        gogocash_user_id: original,
        linked_how: 'id_line',
      });

      await expect(
        fake.service.linkThread(String(thread._id), String(other)),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'THREAD_ALREADY_LINKED' },
      });
      expect(String(fake.threads[0]?.gogocash_user_id)).toBe(String(original));
    });

    it('refuses when another admin links between the read and the write', async () => {
      const userId = new Types.ObjectId();
      const fake = makeFakes({ users: [{ _id: userId }] });
      const thread = fake.seedThread({ channel: 'line_oa' });
      fake.hooks.beforeThreadUpdateOne = () => {
        thread.gogocash_user_id = new Types.ObjectId();
      };

      await expect(
        fake.service.linkThread(String(thread._id), String(userId)),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'THREAD_ALREADY_LINKED' },
      });
    });

    it('links an unlinked LINE thread as admin', async () => {
      const userId = new Types.ObjectId();
      const fake = makeFakes({ users: [{ _id: userId }] });
      const thread = fake.seedThread({ channel: 'line_oa' });

      const detail = await fake.service.linkThread(
        String(thread._id),
        String(userId),
      );

      expect(detail.thread).toMatchObject({
        linked: true,
        gogocashUserId: String(userId),
        linkedHow: 'admin',
      });
    });
  });

  describe('T9 — storeInbound writes status only after the message insert', () => {
    it('does not re-open a thread when a duplicate races past the pre-check', async () => {
      const fake = makeFakes();
      const before = new Date('2026-09-01T00:00:00.000Z');
      const thread = fake.seedThread({
        channel: 'line_oa',
        channel_user_id: 'U-race',
        status: 'waiting_customer',
        last_inbound_at: before,
      });
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'line_oa',
        direction: 'inbound',
        provider_message_id: 'm-race',
        body: 'hi',
      });
      // The duplicate slips past findOne (a concurrent redelivery) and only
      // the unique index catches it.
      fake.hooks.messageFindOneReturnsNull = true;

      const payload = lineMessage('U-race', 'm-race', Date.now());
      await expect(fake.ingestLine(payload)).resolves.toEqual({ accepted: 0 });

      expect(fake.threads[0]?.status).toBe('waiting_customer');
      expect(dateMs(fake.threads[0]?.last_inbound_at)).toBe(before.getTime());
    });

    // Stress finding: ids were only checked for truthiness, so an object id
    // in a signed payload reached the thread/message queries as an operator —
    // matching another sender's thread, or throwing a CastError that failed
    // the whole batch (and every LINE redelivery of it).
    it('skips LINE and Messenger events whose ids are not strings, and still stores the rest of the batch', async () => {
      const fake = makeFakes();
      const victim = fake.seedThread({
        channel: 'line_oa',
        channel_user_id: 'U-victim',
      });
      const good = lineMessage('U-good', 'm-good', Date.now()).events[0];
      const result = await fake.ingestLine({
        events: [
          { ...good, source: { type: 'user', userId: { $gt: '' } } },
          { ...good, message: { ...good.message, id: { $ne: null } } },
          { ...good, source: { type: 'user', userId: 12345 } },
          good,
        ],
      });
      expect(result).toEqual({ accepted: 1 });
      expect(fake.messages.filter((m) => m.thread_id === victim._id)).toEqual(
        [],
      );
      expect(fake.threads.map((t) => t.channel_user_id).sort()).toEqual(
        ['U-good', 'U-victim'].sort(),
      );

      const fb = await fake.ingestMessenger({
        entry: [
          {
            messaging: [
              {
                sender: { id: { $gt: '' } },
                timestamp: Date.now(),
                message: { mid: 'mid-bad', text: 'x' },
              },
              {
                sender: { id: 'PSID-good' },
                timestamp: Date.now(),
                message: { mid: { $ne: null }, text: 'x' },
              },
            ],
          },
        ],
      });
      expect(fb).toEqual({ accepted: 0 });
      expect(fake.messages.filter((m) => m.channel === 'messenger')).toEqual(
        [],
      );
    });
  });

  /*
   * LOW 7 — the admin UI sends no client_request_id today. A retry after an
   * unclear failure must not buy a second paid LINE push, and a failure AFTER
   * a successful send must not surface as a 500.
   */
  describe('staff send without client_request_id', () => {
    const okPost = () =>
      jest.fn(async (_url: string, _init?: unknown) => ({
        ok: true,
        status: 200,
      }));

    it('treats the same reply from the same staff within the window as one send', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = okPost();
      const t0 = new Date('2026-09-27T03:00:10.000Z');

      const first = await fake.service.sendReply(
        String(thread._id),
        'ขอบคุณค่ะ',
        { id: 'admin-1' },
        { post, now: t0 },
      );
      const retry = await fake.service.sendReply(
        String(thread._id),
        'ขอบคุณค่ะ',
        { id: 'admin-1' },
        { post, now: new Date(t0.getTime() + 30_000) },
      );

      expect(post).toHaveBeenCalledTimes(1);
      expect(first).toMatchObject({ duplicate: false, deliveryState: 'sent' });
      expect(retry).toMatchObject({
        ok: true,
        duplicate: true,
        deliveryState: 'sent',
        messageId: first.messageId,
      });
      expect(fake.messages).toHaveLength(1);
    });

    it('still dedupes a retry that crosses a window boundary', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = okPost();
      const boundary = 2 * 60 * 1000 * 14_860_000; // a multiple of the window

      await fake.service.sendReply(
        String(thread._id),
        'ok',
        { id: 'admin-1' },
        { post, now: new Date(boundary - 1_000) },
      );
      const retry = await fake.service.sendReply(
        String(thread._id),
        'ok',
        { id: 'admin-1' },
        { post, now: new Date(boundary + 1_000) },
      );

      expect(post).toHaveBeenCalledTimes(1);
      expect(retry.duplicate).toBe(true);
    });

    it('sends again for different text, another staff member, or after the window', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = okPost();
      const t0 = new Date('2026-09-27T03:00:10.000Z');
      const send = (text: string, admin: string, at: Date) =>
        fake.service.sendReply(
          String(thread._id),
          text,
          { id: admin },
          { post, now: at },
        );

      await send('ok', 'admin-1', t0);
      await send('ok thanks', 'admin-1', t0);
      await send('ok', 'admin-2', t0);
      await send('ok', 'admin-1', new Date(t0.getTime() + 10 * 60_000));

      expect(post).toHaveBeenCalledTimes(4);
      expect(fake.messages).toHaveLength(4);
    });

    it('returns the sent result instead of a 500 when the state write fails after a successful push, and a retry pushes nothing', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const post = okPost();
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      fake.hooks.failMessageStateWrite = 'sent';
      const t0 = new Date('2026-09-27T03:00:10.000Z');

      const result = await fake.service.sendReply(
        String(thread._id),
        'done',
        { id: 'admin-1' },
        { post, now: t0 },
      );
      expect(result).toMatchObject({
        ok: true,
        duplicate: false,
        deliveryState: 'sent',
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('support.outbound_state_write_failed'),
      );
      // No message text or provider id in the log line.
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('done');

      const retry = await fake.service.sendReply(
        String(thread._id),
        'done',
        { id: 'admin-1' },
        { post, now: new Date(t0.getTime() + 5_000) },
      );
      expect(post).toHaveBeenCalledTimes(1);
      expect(retry.duplicate).toBe(true);
    });

    it('carries one X-Line-Retry-Key across a retried claim, and a 409 for that key counts as delivered', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const t0 = new Date('2026-09-27T03:00:10.000Z');
      // The first push timed out at our end although LINE accepted it.
      const ambiguous = jest.fn(async (_url: string, _init?: unknown) => ({
        ok: false,
        status: 504,
      }));
      await expect(
        fake.service.sendReply(
          String(thread._id),
          'on it',
          { id: 'admin-1' },
          { post: ambiguous, now: t0 },
        ),
      ).rejects.toThrow('LINE Push failed.');
      expect(fake.messages[0]?.delivery_state).toBe('failed');

      const alreadyAccepted = jest.fn(
        async (_url: string, _init?: unknown) => ({ ok: false, status: 409 }),
      );
      const retried = await fake.service.sendReply(
        String(thread._id),
        'on it',
        { id: 'admin-1' },
        { post: alreadyAccepted, now: new Date(t0.getTime() + 20_000) },
      );

      const keyOf = (mock: jest.Mock) =>
        (mock.mock.calls[0][1] as { headers: Record<string, string> }).headers[
          'X-Line-Retry-Key'
        ];
      expect(keyOf(ambiguous)).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(keyOf(alreadyAccepted)).toBe(keyOf(ambiguous));
      expect(retried).toMatchObject({
        duplicate: false,
        deliveryState: 'sent',
      });
      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.delivery_state).toBe('sent');
    });
  });

  /*
   * LOW 9 — Meta echoes every page message back, including the staff replies
   * we sent. Those echoes must not become a second outbound row.
   */
  describe('Messenger echoes of our own staff replies', () => {
    it('tags the Send API call with the claim key and drops its echo', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-own',
        last_inbound_at: new Date(),
      });
      const post = jest.fn(async (_url: string, _init?: unknown) => ({
        ok: true,
        status: 200,
      }));
      const clientRequestId = randomUUID();

      const sent = await fake.service.sendReply(
        String(thread._id),
        'We are checking',
        { id: 'admin-1' },
        { post, clientRequestId },
      );
      const body = JSON.parse(
        (post.mock.calls[0][1] as { body: string }).body,
      ) as { message: { metadata?: string } };
      expect(body.message.metadata).toBe(sent.providerMessageId);

      await fake.ingestMessenger({
        entry: [
          {
            messaging: [
              {
                sender: { id: 'PAGE' },
                recipient: { id: 'PSID-own' },
                timestamp: Date.now(),
                message: {
                  mid: 'mid-own-echo',
                  text: 'We are checking',
                  is_echo: true,
                  metadata: sent.providerMessageId,
                },
              },
            ],
          },
        ],
      });

      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.provider_message_id).toBe(
        sent.providerMessageId,
      );
    });

    it('marks a still-pending claim sent when its echo arrives first', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-pending',
        last_inbound_at: new Date(),
      });
      const claimKey = `out:${String(thread._id)}:${randomUUID()}`;
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'messenger',
        direction: 'outbound',
        provider_message_id: claimKey,
        body: 'hi',
        sent_by_admin_id: 'admin-1',
        delivery_state: 'pending',
      });

      await fake.ingestMessenger({
        entry: [
          {
            messaging: [
              {
                sender: { id: 'PAGE' },
                recipient: { id: 'PSID-pending' },
                timestamp: Date.now(),
                message: {
                  mid: 'mid-early-echo',
                  text: 'hi',
                  is_echo: true,
                  metadata: claimKey,
                },
              },
            ],
          },
        ],
      });

      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.delivery_state).toBe('sent');
    });

    it('still records a page echo that is not one of our claims', async () => {
      const fake = makeFakes();
      fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-meta-inbox',
        last_inbound_at: new Date(),
      });

      await fake.ingestMessenger({
        entry: [
          {
            messaging: [
              {
                sender: { id: 'PAGE' },
                recipient: { id: 'PSID-meta-inbox' },
                timestamp: Date.now(),
                message: {
                  mid: 'mid-meta',
                  text: 'typed in Meta Business Suite',
                  is_echo: true,
                  metadata: 'out:not-a-claim-of-ours',
                },
              },
            ],
          },
        ],
      });

      expect(fake.messages).toHaveLength(1);
      expect(fake.messages[0]?.provider_message_id).toBe('mid-meta');
    });
  });

  describe('last_message_at / retain_until', () => {
    it('is maintained on inbound, staff send and Messenger echo writes', async () => {
      const fake = makeFakes();
      const inboundAt = Date.parse('2026-09-20T01:00:00.000Z');
      await fake.ingestLine(lineMessage('U-t', 'm-t', inboundAt));
      const [thread] = fake.threads;
      expect(dateMs(thread?.last_message_at)).toBe(inboundAt);
      expect(dateMs(thread?.retain_until)).toBe(
        inboundAt + 730 * 24 * 60 * 60 * 1000,
      );

      const now = new Date('2026-09-21T02:00:00.000Z');
      await fake.service.sendReply(
        String(thread?._id),
        'ok',
        { id: 'a' },
        {
          now,
          post: async () => ({ ok: true, status: 200 }),
        },
      );
      expect(dateMs(fake.threads[0]?.last_message_at)).toBe(now.getTime());
      expect(fake.threads[0]?.status).toBe('waiting_customer');

      // A Messenger page echo (staff replying from Meta's own inbox) is
      // activity too.
      const messenger = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-echo',
        last_message_at: new Date('2026-09-01T00:00:00.000Z'),
      });
      const echoAt = Date.parse('2026-09-22T03:00:00.000Z');
      await fake.ingestMessenger({
        entry: [
          {
            messaging: [
              {
                sender: { id: 'PAGE' },
                recipient: { id: 'PSID-echo' },
                timestamp: echoAt,
                message: { mid: 'mid-echo', text: 'from page', is_echo: true },
              },
            ],
          },
        ],
      });
      expect(dateMs(messenger.last_message_at)).toBe(echoAt);
      expect(dateMs(messenger.retain_until)).toBe(
        echoAt + 730 * 24 * 60 * 60 * 1000,
      );
    });

    it('moves retain_until before storing an inbound message, so a racing retention sweep keeps the thread', async () => {
      const fake = makeFakes();
      const due = new Date('2024-01-01T00:00:00.000Z');
      const thread = fake.seedThread({
        channel_user_id: 'U-due',
        status: 'closed',
        retain_until: due,
      });
      fake.hooks.beforeInboundCreate = () => {
        // The sweep read the thread as due and deletes it only while
        // retain_until has not moved (support-retention.service.ts).
        const index = fake.threads.findIndex(
          (row) => row._id === thread._id && eq(row.retain_until, due),
        );
        if (index >= 0) fake.threads.splice(index, 1);
      };
      const inboundAt = Date.parse('2026-09-20T01:00:00.000Z');

      await expect(
        fake.ingestLine(lineMessage('U-due', 'm-due', inboundAt)),
      ).resolves.toEqual({ accepted: 1 });

      expect(fake.threads.map((row) => String(row._id))).toEqual([
        String(thread._id),
      ]);
      expect(String(fake.messages[0]?.thread_id)).toBe(String(thread._id));
      expect(dateMs(thread.retain_until)).toBe(
        inboundAt + 730 * 24 * 60 * 60 * 1000,
      );
      expect(thread.status).toBe('open');
    });

    it('restores a thread deleted under the insert with the same id, so the inbound message is never orphaned', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({
        channel_user_id: 'U-gone',
        retain_until: new Date('2027-01-01T00:00:00.000Z'),
      });
      fake.hooks.afterInboundCreate = () => {
        fake.threads.splice(0, fake.threads.length);
      };
      const inboundAt = Date.parse('2026-09-20T01:00:00.000Z');

      await expect(
        fake.ingestLine(lineMessage('U-gone', 'm-gone', inboundAt)),
      ).resolves.toEqual({ accepted: 1 });

      expect(fake.messages).toHaveLength(1);
      const restored = fake.threads.find(
        (row) => String(row._id) === String(fake.messages[0]?.thread_id),
      );
      expect(String(restored?._id)).toBe(String(thread._id));
      expect(restored).toMatchObject({
        channel: 'line_oa',
        channel_user_id: 'U-gone',
        gogocash_user_id: null,
        linked_how: null,
        status: 'open',
      });
      expect(dateMs(restored?.retain_until)).toBe(
        inboundAt + 730 * 24 * 60 * 60 * 1000,
      );
    });

    it('moves the inbound message to the thread another writer re-created under a new id', async () => {
      const fake = makeFakes();
      fake.seedThread({
        channel_user_id: 'U-re',
        retain_until: new Date('2027-01-01T00:00:00.000Z'),
      });
      fake.hooks.afterInboundCreate = () => {
        fake.threads.splice(0, fake.threads.length);
        fake.seedThread({ channel_user_id: 'U-re' });
      };

      await fake.ingestLine(lineMessage('U-re', 'm-re', Date.now()));

      expect(fake.threads).toHaveLength(1);
      expect(String(fake.messages[0]?.thread_id)).toBe(
        String(fake.threads[0]?._id),
      );
    });

    it('moves retain_until before a staff reply claim, so a racing retention sweep keeps the thread and the reply', async () => {
      const fake = makeFakes();
      const due = new Date('2024-01-01T00:00:00.000Z');
      const thread = fake.seedThread({
        channel_user_id: 'U-due-reply',
        status: 'closed',
        retain_until: due,
      });
      fake.hooks.beforeOutboundCreate = sweepThreadIfUnmoved(fake, thread, due);
      const now = new Date('2026-09-21T02:00:00.000Z');

      await fake.service.sendReply(
        String(thread._id),
        'still here',
        { id: 'a' },
        { now, post: async () => ({ ok: true, status: 200 }) },
      );

      expect(fake.threads.map((row) => String(row._id))).toEqual([
        String(thread._id),
      ]);
      expect(fake.messages).toHaveLength(1);
      expect(String(fake.messages[0]?.thread_id)).toBe(String(thread._id));
      expect(dateMs(thread.retain_until)).toBe(
        now.getTime() + 730 * 24 * 60 * 60 * 1000,
      );
    });

    it('refuses a staff reply before any provider call when its thread was deleted after the read', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel_user_id: 'U-gone-reply' });
      // Retention or erasure removes the thread after sendReply read it.
      fake.hooks.beforeThreadUpdateOne = () => {
        fake.threads.splice(0, fake.threads.length);
      };
      let posts = 0;

      await expect(
        fake.service.sendReply(
          String(thread._id),
          'hello',
          { id: 'a' },
          {
            post: async () => {
              posts += 1;
              return { ok: true, status: 200 };
            },
          },
        ),
      ).rejects.toMatchObject({ status: 404 });

      expect(posts).toBe(0);
      expect(fake.messages).toHaveLength(0);
    });

    it('moves retain_until before storing a page echo, so a racing retention sweep keeps the thread and the echo', async () => {
      const fake = makeFakes();
      const due = new Date('2024-01-01T00:00:00.000Z');
      const thread = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-due',
        retain_until: due,
      });
      fake.hooks.beforeOutboundCreate = sweepThreadIfUnmoved(fake, thread, due);
      const echoAt = Date.parse('2026-09-22T03:00:00.000Z');

      await fake.ingestMessenger(pageEcho('PSID-due', 'mid-due-echo', echoAt));

      expect(fake.threads.map((row) => String(row._id))).toEqual([
        String(thread._id),
      ]);
      expect(fake.messages).toHaveLength(1);
      expect(String(fake.messages[0]?.thread_id)).toBe(String(thread._id));
      expect(dateMs(thread.retain_until)).toBe(
        echoAt + 730 * 24 * 60 * 60 * 1000,
      );
    });

    it('drops a page echo whose thread was deleted after the read, so it never points at nothing', async () => {
      const fake = makeFakes();
      fake.seedThread({ channel: 'messenger', channel_user_id: 'PSID-gone' });
      fake.hooks.beforeThreadUpdateOne = () => {
        fake.threads.splice(0, fake.threads.length);
      };

      await expect(
        fake.ingestMessenger(
          pageEcho('PSID-gone', 'mid-gone-echo', Date.now()),
        ),
      ).resolves.toBeDefined();

      expect(fake.threads).toHaveLength(0);
      expect(fake.messages).toHaveLength(0);
    });
  });

  describe('G1 — index bootstrap', () => {
    it('creates the support indexes once per process', async () => {
      const fake = makeFakes();
      await fake.ingestLine(lineMessage('U-a', 'm-a', Date.now()));
      await fake.ingestLine(lineMessage('U-b', 'm-b', Date.now()));
      const [thread] = fake.threads;
      await fake.service.sendReply(
        String(thread?._id),
        'ok',
        { id: 'a' },
        {
          post: async () => ({ ok: true, status: 200 }),
        },
      );

      expect(fake.threadIndexCalls).toHaveLength(THREAD_INDEX_COUNT);
      expect(fake.messageIndexCalls).toHaveLength(MESSAGE_INDEX_COUNT);
      expect(fake.threadIndexCalls).toContainEqual([
        { channel: 1, channel_user_id: 1 },
        { unique: true },
      ]);
      expect(fake.messageIndexCalls).toContainEqual([
        { channel: 1, provider_message_id: 1 },
        { unique: true },
      ]);
      await expect(
        fake.service.requireSupportStorageReady(),
      ).resolves.toBeUndefined();
    });

    it('a failed index build blocks only the new (member) writes and never logs key values', async () => {
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const fake = makeFakes({
        failThreadIndex: Object.assign(
          new Error(
            'E11000 duplicate key error dup key: { channel_user_id: "U-secret-dup" }',
          ),
          { code: 11000 },
        ),
      });

      await expect(
        fake.ingestLine(lineMessage('U-c', 'm-c', Date.now())),
      ).resolves.toEqual({ accepted: 1 });
      const [thread] = fake.threads;
      const post = jest.fn(async () => ({ ok: true, status: 200 }));
      await fake.service.sendReply(
        String(thread?._id),
        'ok',
        { id: 'a' },
        {
          post,
        },
      );
      expect(post).toHaveBeenCalledTimes(1);

      await expect(
        fake.service.requireSupportStorageReady(),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'SUPPORT_STORAGE_NOT_READY' },
      });

      const logged = errorLog.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('SUPPORT_INDEX_BUILD_FAILED');
      expect(logged).toContain('11000');
      expect(logged).not.toContain('U-secret-dup');

      // Within the retry cooldown the build is not re-attempted per request.
      const callsAfterFailure = fake.threadIndexCalls.length;
      await fake.ingestLine(lineMessage('U-d', 'm-d', Date.now()));
      expect(fake.threadIndexCalls).toHaveLength(callsAfterFailure);
    });
  });

  describe('paged list (paged=1)', () => {
    it('sorts by last_message_at desc with a last_inbound_at fallback and pages with an opaque cursor', async () => {
      const fake = makeFakes();
      const newest = fake.seedThread({
        channel: 'line_oa',
        last_message_at: new Date('2026-09-25T00:00:00Z'),
        last_inbound_at: new Date('2026-09-20T00:00:00Z'),
      });
      // Legacy row: no last_message_at yet (pre-backfill).
      const legacy = fake.seedThread({
        channel: 'messenger',
        last_inbound_at: new Date('2026-09-24T00:00:00Z'),
      });
      delete legacy.last_message_at;
      const oldest = fake.seedThread({
        channel: 'in_app',
        status: 'self_serve',
        last_message_at: new Date('2026-09-23T00:00:00Z'),
        last_inbound_at: new Date('2026-09-23T00:00:00Z'),
      });

      const first = await fake.service.listThreadsPaged({ limit: 2 });
      expect(first.items.map((row) => row.id)).toEqual([
        String(newest._id),
        String(legacy._id),
      ]);
      expect(first.next_cursor).toEqual(expect.any(String));
      expect(first.next_cursor.length).toBeLessThanOrEqual(64);

      const second = await fake.service.listThreadsPaged({
        limit: 2,
        cursor: first.next_cursor,
      });
      expect(second.items.map((row) => row.id)).toEqual([String(oldest._id)]);
      expect(second.next_cursor).toBeNull();
    });

    it('filters by channel and by unanswered (staff-queue statuses only)', async () => {
      const fake = makeFakes();
      const open = fake.seedThread({ channel: 'line_oa', status: 'open' });
      fake.seedThread({ channel: 'line_oa', status: 'waiting_customer' });
      fake.seedThread({ channel: 'in_app', status: 'self_serve' });
      const inAppOpen = fake.seedThread({ channel: 'in_app', status: 'open' });

      const unanswered = await fake.service.listThreadsPaged({
        unanswered: true,
      });
      expect(unanswered.items.map((row) => row.id).sort()).toEqual(
        [String(open._id), String(inAppOpen._id)].sort(),
      );

      const inApp = await fake.service.listThreadsPaged({ channel: 'in_app' });
      expect(inApp.items.every((row) => row.channel === 'in_app')).toBe(true);
      expect(inApp.items).toHaveLength(2);
    });

    // Stress finding: the list (polled every 15s per staff member) sorted on a
    // computed `$ifNull(last_message_at, last_inbound_at)`, which no index can
    // serve — a collection scan plus an in-memory sort of every thread per
    // poll (explain: COLLSCAN). Each branch now sorts on a stored, indexed
    // field before anything else runs.
    it('sorts on an indexed field before any computed stage (index-backed scan)', async () => {
      const fake = makeFakes();
      fake.seedThread({ channel: 'line_oa', status: 'open' });
      const seen: Row[][] = [];
      // The list adapter's own chat model (#6468 Part 9b: the service holds
      // no chat model).
      const model = fake.threadModel as unknown as {
        aggregate: (p: Row[]) => Promise<Row[]>;
      };
      const original = model.aggregate;
      model.aggregate = async (pipeline: Row[]) => {
        seen.push(pipeline);
        return original(pipeline);
      };

      await fake.service.listThreadsPaged({ limit: 5, unanswered: true });

      const [pipeline] = seen;
      expect(pipeline[0]).toHaveProperty('$match');
      expect(pipeline[1]).toEqual({ $sort: { last_message_at: -1, _id: -1 } });
      const union = pipeline.find((stage) => stage.$unionWith) as
        { $unionWith: { pipeline: Row[] } } | undefined;
      expect(union?.$unionWith.pipeline[1]).toEqual({
        $sort: { last_inbound_at: -1, _id: -1 },
      });
      const firstComputed = pipeline.findIndex((stage) => stage.$addFields);
      const firstSort = pipeline.findIndex((stage) => stage.$sort);
      expect(firstSort).toBeLessThan(firstComputed);
    });

    it('rejects a tampered cursor with 400 INVALID_CURSOR', async () => {
      const fake = makeFakes();
      await expect(
        fake.service.listThreadsPaged({ cursor: 'bm90LWEtY3Vyc29y' }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'INVALID_CURSOR' },
      });
    });
  });

  describe('paged thread (paged=1)', () => {
    it('returns the newest page ascending with next_before for older pages', async () => {
      const fake = makeFakes();
      const thread = fake.seedThread({ channel: 'line_oa' });
      const base = Date.parse('2026-09-20T00:00:00Z');
      for (let i = 0; i < 5; i += 1) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'line_oa',
          direction: i % 2 === 0 ? 'inbound' : 'outbound',
          provider_message_id: `m-${i}`,
          body: `b${i}`,
          createdAt: new Date(base + i * 1000),
        });
      }

      const page1 = await fake.service.getThreadPaged(String(thread._id), {
        limit: 2,
      });
      expect(page1.messages.map((row) => row.body)).toEqual(['b3', 'b4']);
      expect(page1.messages[0]).toMatchObject({
        kind: 'text',
        deliveryState: 'sent',
      });
      const page2 = await fake.service.getThreadPaged(String(thread._id), {
        limit: 2,
        before: page1.next_before as string,
      });
      expect(page2.messages.map((row) => row.body)).toEqual(['b1', 'b2']);
      const page3 = await fake.service.getThreadPaged(String(thread._id), {
        limit: 2,
        before: page2.next_before as string,
      });
      expect(page3.messages.map((row) => row.body)).toEqual(['b0']);
      expect(page3.next_before).toBeNull();
    });
  });
});

/**
 * S5 (plan 2026-09-27 §8.1): free LINE `replyToken` auto-acknowledgement,
 * behind `LINE_REPLY_ACK_ENABLED` (default off). At most one ack per thread
 * per 12h, only for a new 1:1 message (never a duplicate or a redelivery), and
 * the reply token is never stored or logged.
 */
describe('SupportInboxService LINE reply-ack (S5)', () => {
  const REPLY_TOKEN = 'reply-token-7f3a9c';
  const MEMBER_TEXT = 'my order is missing please help';
  const HOUR_MS = 60 * 60 * 1000;

  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_SECRET = LINE_SECRET;
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'line-token';
    process.env.LINE_REPLY_ACK_ENABLED = '1';
    delete process.env.SUPPORT_HOURS_JSON;
  });

  afterEach(() => {
    delete process.env.LINE_MESSAGING_CHANNEL_SECRET;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    delete process.env.LINE_REPLY_ACK_ENABLED;
    delete process.env.SUPPORT_HOURS_JSON;
    jest.restoreAllMocks();
  });

  function okPost() {
    return jest.fn(async (_url: string, _init?: unknown) => ({
      ok: true,
      status: 200,
    }));
  }

  function event(
    over: {
      userId?: string;
      messageId?: string;
      replyToken?: string;
      timestamp?: number;
      sourceType?: string;
      isRedelivery?: boolean;
      mode?: string;
    } = {},
  ) {
    return {
      type: 'message',
      mode: over.mode ?? 'active',
      timestamp: over.timestamp ?? Date.now(),
      replyToken: over.replyToken ?? REPLY_TOKEN,
      deliveryContext: { isRedelivery: over.isRedelivery ?? false },
      source: {
        userId: over.userId ?? 'U-ack',
        type: over.sourceType ?? 'user',
      },
      message: {
        id: over.messageId ?? 'm-ack-1',
        type: 'text',
        text: MEMBER_TEXT,
      },
    };
  }

  function replyCalls(post: jest.Mock) {
    return post.mock.calls.filter(([url]) => url === LINE_REPLY_URL);
  }

  it('makes no reply call while the flag is off (unset or not the literal "1")', async () => {
    for (const value of [undefined, '0', 'true', ' 1 ']) {
      if (value === undefined) delete process.env.LINE_REPLY_ACK_ENABLED;
      else process.env.LINE_REPLY_ACK_ENABLED = value;
      const fake = makeFakes();
      const post = okPost();

      await expect(
        fake.ingestLine({ events: [event()] }, { post }),
      ).resolves.toEqual({ accepted: 1 });

      expect(post).not.toHaveBeenCalled();
      expect(fake.messages.map((row) => row.direction)).toEqual(['inbound']);
      expect(fake.threads[0]?.last_auto_ack_at ?? null).toBeNull();
    }
  });

  it('replies once to a new message and records it as a free line_reply auto-reply', async () => {
    const fake = makeFakes();
    const post = okPost();

    await expect(
      fake.ingestLine({ events: [event()] }, { post }),
    ).resolves.toEqual({ accepted: 1 });

    expect(post).toHaveBeenCalledTimes(1);
    const [url, init] = post.mock.calls[0] as [
      string,
      { headers: Record<string, string>; body: string; timeoutMs?: number },
    ];
    expect(url).toBe(LINE_REPLY_URL);
    expect(init.timeoutMs).toBe(2_000);
    expect(init.headers.Authorization).toBe('Bearer line-token');
    expect(init.headers).not.toHaveProperty('X-Line-Retry-Key');
    const sent = JSON.parse(init.body) as {
      replyToken: string;
      messages: Array<{ type: string; text: string }>;
    };
    expect(sent.replyToken).toBe(REPLY_TOKEN);
    expect(sent.messages).toHaveLength(1);

    const [thread] = fake.threads;
    const ack = fake.messages.find((row) => row.direction === 'outbound');
    expect(ack).toMatchObject({
      thread_id: thread?._id,
      channel: 'line_oa',
      provider_message_id: 'ack:m-ack-1',
      direction: 'outbound',
      kind: 'auto_reply',
      system_code: 'ack',
      sent_by_admin_id: null,
      delivery_kind: 'line_reply',
      delivery_state: 'sent',
      body: sent.messages[0]?.text,
    });
    expect(thread?.last_auto_ack_at).toBeInstanceOf(Date);
    // The ack answers nothing: the thread stays in the staff queue.
    expect(thread?.status).toBe('open');
  });

  it('never replies to a duplicate delivery of the same message', async () => {
    const fake = makeFakes();
    const post = okPost();
    const payload = { events: [event()] };

    await fake.ingestLine(payload, { post });
    await expect(fake.ingestLine(payload, { post })).resolves.toEqual({
      accepted: 0,
    });

    expect(replyCalls(post)).toHaveLength(1);
    expect(
      fake.messages.filter((row) => row.direction === 'outbound'),
    ).toHaveLength(1);
  });

  it('never replies to a redelivered event, even when it is stored for the first time', async () => {
    const fake = makeFakes();
    const post = okPost();

    await expect(
      fake.ingestLine({ events: [event({ isRedelivery: true })] }, { post }),
    ).resolves.toEqual({ accepted: 1 });

    expect(post).not.toHaveBeenCalled();
    expect(fake.threads[0]?.last_auto_ack_at ?? null).toBeNull();
  });

  it('never replies into a group or room, or in standby mode', async () => {
    const fake = makeFakes();
    const post = okPost();

    await fake.ingestLine(
      {
        events: [
          event({ userId: 'U-g', messageId: 'm-g', sourceType: 'group' }),
          event({ userId: 'U-r', messageId: 'm-r', sourceType: 'room' }),
          event({ userId: 'U-s', messageId: 'm-s', mode: 'standby' }),
        ],
      },
      { post },
    );

    expect(post).not.toHaveBeenCalled();
  });

  it('acknowledges a thread at most once per 12h', async () => {
    const fake = makeFakes();
    const post = okPost();

    await fake.ingestLine({ events: [event({ messageId: 'm-1' })] }, { post });
    await fake.ingestLine(
      { events: [event({ messageId: 'm-2', replyToken: 'reply-2' })] },
      { post },
    );
    expect(replyCalls(post)).toHaveLength(1);

    // 13 hours later the next new message is acknowledged again.
    const [thread] = fake.threads;
    if (!thread) throw new Error('thread expected');
    thread.last_auto_ack_at = new Date(Date.now() - 13 * HOUR_MS);
    await fake.ingestLine(
      { events: [event({ messageId: 'm-3', replyToken: 'reply-3' })] },
      { post },
    );
    expect(replyCalls(post)).toHaveLength(2);
    expect(
      fake.messages
        .filter((row) => row.direction === 'outbound')
        .map((row) => row.provider_message_id),
    ).toEqual(['ack:m-1', 'ack:m-3']);
  });

  it('sends one ack for several messages from the same member in one webhook', async () => {
    const fake = makeFakes();
    const post = okPost();

    await expect(
      fake.ingestLine(
        {
          events: [
            event({ messageId: 'm-a', replyToken: 'reply-a' }),
            event({ messageId: 'm-b', replyToken: 'reply-b' }),
          ],
        },
        { post },
      ),
    ).resolves.toEqual({ accepted: 2 });

    expect(replyCalls(post)).toHaveLength(1);
  });

  it('still returns { accepted } when LINE refuses the reply (4xx), writes no ack row, and lets the next message try again', async () => {
    const fake = makeFakes();
    const invalidToken = jest.fn(async () => ({ ok: false, status: 400 }));
    const rateLimited = jest.fn(async () => ({ ok: false, status: 429 }));

    await expect(
      fake.ingestLine(
        { events: [event({ messageId: 'm-f1' })] },
        { post: invalidToken },
      ),
    ).resolves.toEqual({ accepted: 1 });
    await expect(
      fake.ingestLine(
        { events: [event({ messageId: 'm-f2', replyToken: 'reply-f2' })] },
        { post: rateLimited },
      ),
    ).resolves.toEqual({ accepted: 1 });

    expect(invalidToken).toHaveBeenCalledTimes(1);
    expect(rateLimited).toHaveBeenCalledTimes(1);
    const outbound = fake.messages.filter(
      (row) => row.direction === 'outbound',
    );
    expect(outbound).toEqual([]);
    expect(fake.threads[0]?.last_auto_ack_at ?? null).toBeNull();

    const post = okPost();
    await fake.ingestLine(
      { events: [event({ messageId: 'm-f3', replyToken: 'reply-f3' })] },
      { post },
    );
    expect(replyCalls(post)).toHaveLength(1);
  });

  it('keeps the 12h slot when the reply outcome is unknown (timeout, network error, 5xx), so no second ack follows', async () => {
    const outcomes: Array<{
      reason: string;
      status: string;
      post: () => Promise<{ ok: boolean; status: number }>;
    }> = [
      {
        reason: 'timeout',
        status: 'none',
        post: async () => {
          throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
        },
      },
      {
        reason: 'network',
        status: 'none',
        post: async () => {
          throw new Error('ECONNRESET');
        },
      },
      {
        reason: 'http_error',
        status: '503',
        post: async () => ({ ok: false, status: 503 }),
      },
    ];
    for (const outcome of outcomes) {
      const logs: string[] = [];
      jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map((arg) => String(arg)).join(' '));
        });
      const fake = makeFakes();
      const ambiguous = jest.fn(outcome.post);

      await expect(
        fake.ingestLine(
          { events: [event({ messageId: 'm-u1' })] },
          { post: ambiguous },
        ),
      ).resolves.toEqual({ accepted: 1 });

      expect(ambiguous).toHaveBeenCalledTimes(1);
      // LINE may already have delivered it: the slot stays claimed...
      expect(fake.threads[0]?.last_auto_ack_at).toBeInstanceOf(Date);
      // ...but nothing claims it was sent.
      expect(
        fake.messages.filter((row) => row.direction === 'outbound'),
      ).toEqual([]);
      expect(logs).toContain(
        `support.line_ack result=unknown reason=${outcome.reason} status=${outcome.status}`,
      );

      // The next new message inside 12h gets no second ack.
      const post = okPost();
      await expect(
        fake.ingestLine(
          { events: [event({ messageId: 'm-u2', replyToken: 'reply-u2' })] },
          { post },
        ),
      ).resolves.toEqual({ accepted: 1 });
      expect(replyCalls(post)).toHaveLength(0);
      jest.restoreAllMocks();
    }
  });

  it('sends exactly one ack when two webhooks for the same member race', async () => {
    const fake = makeFakes();
    const post = okPost();
    // Hold each thread read until both webhooks have read the thread, so both
    // see it un-acked before either claims the slot. Only the compare-and-set
    // on `last_auto_ack_at` can then stop the second ack.
    let readers = 0;
    let releaseReaders: () => void = () => undefined;
    const bothRead = new Promise<void>((resolve) => {
      releaseReaders = resolve;
    });
    const fallback = setTimeout(() => releaseReaders(), 1_000);
    fake.hooks.afterThreadFindOne = async () => {
      readers += 1;
      if (readers === 2) releaseReaders();
      await bothRead;
    };

    try {
      await expect(
        Promise.all([
          fake.ingestLine(
            { events: [event({ messageId: 'm-r1', replyToken: 'reply-r1' })] },
            { post },
          ),
          fake.ingestLine(
            { events: [event({ messageId: 'm-r2', replyToken: 'reply-r2' })] },
            { post },
          ),
        ]),
      ).resolves.toEqual([{ accepted: 1 }, { accepted: 1 }]);
    } finally {
      clearTimeout(fallback);
    }

    expect(readers).toBe(2);
    expect(fake.threads).toHaveLength(1);
    expect(replyCalls(post)).toHaveLength(1);
    const acks = fake.messages.filter((row) => row.direction === 'outbound');
    expect(acks).toHaveLength(1);
    expect(acks[0]?.provider_message_id).toMatch(/^ack:m-r[12]$/);
    expect(fake.threads[0]?.last_auto_ack_at).toBeInstanceOf(Date);
  });

  it('never stores or logs the reply token or the member text', async () => {
    const logs: string[] = [];
    const capture = (...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(' '));
    };
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(capture);
    }
    process.env.SUPPORT_HOURS_JSON = '{not json';
    const fake = makeFakes();

    await fake.ingestLine(
      { events: [event({ messageId: 'm-ok' })] },
      { post: okPost() },
    );
    await fake.ingestLine(
      { events: [event({ userId: 'U-2', messageId: 'm-bad' })] },
      { post: jest.fn(async () => ({ ok: false, status: 500 })) },
    );

    const stored = JSON.stringify([fake.threads, fake.messages]);
    expect(stored).not.toContain(REPLY_TOKEN);
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(REPLY_TOKEN);
      expect(line).not.toContain(MEMBER_TEXT);
      expect(line).not.toContain('line-token');
      expect(line).not.toContain('U-ack');
    }
    expect(logs.some((line) => line.includes('support.line_ack'))).toBe(true);
  });

  it('adds the configured support hours to the ack, and nothing when unset', async () => {
    const fake = makeFakes();
    const post = okPost();
    await fake.ingestLine({ events: [event({ messageId: 'm-h0' })] }, { post });
    const plain = fake.messages.find(
      (row) => row.provider_message_id === 'ack:m-h0',
    );
    expect(plain?.body).not.toMatch(/\d/);

    process.env.SUPPORT_HOURS_JSON = JSON.stringify({
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      open: '09:00',
      close: '18:00',
    });
    await fake.ingestLine(
      { events: [event({ userId: 'U-h', messageId: 'm-h1' })] },
      { post },
    );
    const withHours = fake.messages.find(
      (row) => row.provider_message_id === 'ack:m-h1',
    );
    expect(withHours?.body).toContain('09:00–18:00');
  });

  it('writes in English or Thai only: the linked member th/en locale, English for vi, Thai for an unlinked LINE sender', async () => {
    const vi = new Types.ObjectId();
    const en = new Types.ObjectId();
    const fake = makeFakes({
      users: [
        { _id: vi, id_line: 'U-vi', locale: 'vi' },
        { _id: en, id_line: 'U-en', locale: 'en' },
      ],
    });
    const post = okPost();

    await fake.ingestLine(
      {
        events: [
          event({ userId: 'U-vi', messageId: 'm-vi', replyToken: 'r-vi' }),
          event({ userId: 'U-en', messageId: 'm-en', replyToken: 'r-en' }),
          event({ userId: 'U-th', messageId: 'm-th', replyToken: 'r-th' }),
        ],
      },
      { post },
    );

    const bodyOf = (id: string) =>
      fake.messages.find((row) => row.provider_message_id === `ack:${id}`)
        ?.body as string;
    // Owner decision 2026-09-27: support is English and Thai only for now.
    expect(bodyOf('m-vi')).toMatch(/^Thanks/);
    expect(bodyOf('m-en')).toMatch(/^Thanks/);
    expect(bodyOf('m-th')).toMatch(/^ขอบคุณ/);
    // The row records the language actually sent, not the saved locale.
    const localeOf = (id: string) =>
      (
        fake.messages.find((row) => row.provider_message_id === `ack:${id}`)
          ?.system_vars as Row | undefined
      )?.locale;
    expect(localeOf('m-vi')).toBe('en');
    expect(localeOf('m-en')).toBe('en');
    expect(localeOf('m-th')).toBe('th');
  });

  it('keeps staff replies on paid Push after an ack', async () => {
    const fake = makeFakes();
    const post = okPost();
    await fake.ingestLine({ events: [event()] }, { post });
    const [thread] = fake.threads;

    await fake.service.sendReply(
      String(thread?._id),
      'hello from staff',
      { id: 'admin-1' },
      { post },
    );

    expect(post.mock.calls.map(([url]) => url)).toEqual([
      LINE_REPLY_URL,
      LINE_PUSH_URL,
    ]);
    const staff = fake.messages.find(
      (row) => row.sent_by_admin_id === 'admin-1',
    );
    expect(staff).toMatchObject({ delivery_kind: 'line_push', kind: 'text' });
  });
});

function dateMs(value: unknown): number {
  if (!(value instanceof Date)) throw new Error('expected a Date');
  return value.getTime();
}

/** A Messenger page echo (staff replying from Meta's own inbox). */
function pageEcho(psid: string, mid: string, timestamp: number) {
  return {
    entry: [
      {
        messaging: [
          {
            sender: { id: 'PAGE' },
            recipient: { id: psid },
            timestamp,
            message: { mid, text: 'from page', is_echo: true },
          },
        ],
      },
    ],
  };
}

/**
 * The retention sweep for a thread it read as due: the thread goes only while
 * `retain_until` has not moved, then every message still pointing at it
 * (support-retention.service.ts).
 */
function sweepThreadIfUnmoved(
  fake: { threads: Row[]; messages: Row[] },
  thread: Row,
  due: Date,
): () => void {
  return () => {
    const index = fake.threads.findIndex(
      (row) => row._id === thread._id && eq(row.retain_until, due),
    );
    if (index < 0) return;
    fake.threads.splice(index, 1);
    for (let i = fake.messages.length - 1; i >= 0; i -= 1) {
      if (String(fake.messages[i]?.thread_id) === String(thread._id)) {
        fake.messages.splice(i, 1);
      }
    }
  };
}

function lineMessage(userId: string, messageId: string, timestamp: number) {
  return {
    events: [
      {
        type: 'message',
        timestamp,
        source: { userId, type: 'user' },
        message: { id: messageId, type: 'text', text: 'hello' },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// In-memory Mongoose fakes (just enough query surface for the service).
// ---------------------------------------------------------------------------

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    !Array.isArray(value) &&
    Object.keys(value).some((key) => key.startsWith('$'))
  );
}

function scalar(value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return value.toHexString();
  return value;
}

function eq(a: unknown, b: unknown): boolean {
  if (b === null) return a === null || a === undefined;
  return scalar(a) === scalar(b) || String(scalar(a)) === String(scalar(b));
}

function cmp(a: unknown, b: unknown): number {
  const x = scalar(a);
  const y = scalar(b);
  if (x === y) return 0;
  if (x === null || x === undefined) return -1;
  if (y === null || y === undefined) return 1;
  return (x as number | string) < (y as number | string) ? -1 : 1;
}

function matches(row: Row, filter: Row): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!(cond as Row[]).some((sub) => matches(row, sub))) return false;
      continue;
    }
    const value = row[key];
    if (isOperatorObject(cond)) {
      for (const [op, arg] of Object.entries(cond)) {
        if (op === '$in' && !(arg as unknown[]).some((a) => eq(value, a))) {
          return false;
        }
        if (op === '$nin' && (arg as unknown[]).some((a) => eq(value, a))) {
          return false;
        }
        if (op === '$ne' && eq(value, arg)) return false;
        if (op === '$lt' && !(cmp(value, arg) < 0)) return false;
        if (op === '$gt' && !(cmp(value, arg) > 0)) return false;
      }
      continue;
    }
    if (!eq(value, cond)) return false;
  }
  return true;
}

function sortRows(rows: Row[], spec: Record<string, 1 | -1>): Row[] {
  const keys = Object.entries(spec);
  return [...rows].sort((a, b) => {
    for (const [key, dir] of keys) {
      const c = cmp(a[key], b[key]);
      if (c !== 0) return c * dir;
    }
    return 0;
  });
}

function evalExpr(row: Row, expr: unknown): unknown {
  if (typeof expr === 'string' && expr.startsWith('$'))
    return row[expr.slice(1)];
  if (isOperatorObject(expr) && '$ifNull' in expr) {
    for (const part of expr.$ifNull as unknown[]) {
      const value = evalExpr(row, part);
      if (value !== null && value !== undefined) return value;
    }
    return null;
  }
  return expr;
}

function applyUpdate(row: Row, update: Row): void {
  Object.assign(row, (update.$set as Row | undefined) ?? {});
  for (const [key, value] of Object.entries((update.$max as Row) ?? {})) {
    if (
      row[key] === null ||
      row[key] === undefined ||
      cmp(value, row[key]) > 0
    ) {
      row[key] = value;
    }
  }
}

function query(rowsFn: () => Row[]) {
  let sortSpec: Record<string, 1 | -1> | undefined;
  let limitN: number | undefined;
  const run = async () => {
    let rows = rowsFn().map((row) => ({ ...row }));
    if (sortSpec) rows = sortRows(rows, sortSpec);
    if (limitN !== undefined) rows = rows.slice(0, limitN);
    return rows;
  };
  const chain = {
    sort(spec: Record<string, 1 | -1>) {
      sortSpec = spec;
      return chain;
    },
    limit(n: number) {
      limitN = n;
      return chain;
    },
    select() {
      return chain;
    },
    lean: run,
    then<T>(resolve: (rows: Row[]) => T, reject?: (e: unknown) => T) {
      return run().then(resolve, reject);
    },
  };
  return chain;
}

function hydrate(store: Row[], row: Row) {
  const doc: Row = { ...row };
  doc.save = async () => {
    for (const [key, value] of Object.entries(doc)) {
      if (typeof value !== 'function') row[key] = value;
    }
    return doc;
  };
  void store;
  return doc;
}

function makeFakes(options?: {
  users?: Array<{ _id: Types.ObjectId; id_line?: string; locale?: string }>;
  failThreadIndex?: Error;
}) {
  const threads: Row[] = [];
  const messages: Row[] = [];
  const threadIndexCalls: unknown[][] = [];
  const messageIndexCalls: unknown[][] = [];
  const hooks: {
    beforeThreadUpdateOne?: () => void;
    /** Awaited after each thread findOne has read its row. */
    afterThreadFindOne?: () => Promise<void>;
    messageFindOneReturnsNull?: boolean;
    /** Throws on the next message updateOne whose $set matches this state. */
    failMessageStateWrite?: string;
    /** Runs once, just before the next inbound message insert. */
    beforeInboundCreate?: () => void;
    /** Runs once, just after the next inbound message insert. */
    afterInboundCreate?: () => void;
    /** Runs once, just before the next outbound message insert. */
    beforeOutboundCreate?: () => void;
    /** Runs once, just after the next outbound message insert. */
    afterOutboundCreate?: () => void;
  } = {};

  const threadModel = {
    collection: {
      createIndex: async (keys: unknown, opts?: unknown) => {
        threadIndexCalls.push(opts === undefined ? [keys] : [keys, opts]);
        if (
          options?.failThreadIndex &&
          (opts as { unique?: boolean } | undefined)?.unique
        ) {
          throw options.failThreadIndex;
        }
        return 'ok';
      },
    },
    find: (filter: Row = {}) =>
      query(() => threads.filter((row) => matches(row, filter))),
    findById: async (id: string) => {
      const row = threads.find((item) => String(item._id) === String(id));
      return row ? hydrate(threads, row) : null;
    },
    findOne: async (filter: Row) => {
      const row = threads.find((item) => matches(item, filter));
      const doc = row ? hydrate(threads, row) : null;
      await hooks.afterThreadFindOne?.();
      return doc;
    },
    findOneAndUpdate: async (
      filter: Row,
      update: Row,
      opts?: { upsert?: boolean },
    ) => {
      let row = threads.find((item) => matches(item, filter));
      if (!row && opts?.upsert) {
        // Like MongoDB: the equality fields of the filter, then
        // $setOnInsert (which may carry an _id), then the other operators.
        const equality = Object.fromEntries(
          Object.entries(filter).filter(
            ([key, value]) => !key.startsWith('$') && !isOperatorObject(value),
          ),
        );
        row = {
          _id: new Types.ObjectId(),
          ...equality,
          ...((update.$setOnInsert as Row) ?? {}),
        };
        threads.push(row);
        applyUpdate(row, update);
      } else if (row) {
        applyUpdate(row, update);
      }
      return row ? hydrate(threads, row) : null;
    },
    updateOne: async (filter: Row, update: Row) => {
      hooks.beforeThreadUpdateOne?.();
      const row = threads.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    aggregate: async (pipeline: Row[]) => runThreadPipeline(pipeline),
  };

  // `$unionWith` re-reads the same collection through its own pipeline.
  function runThreadPipeline(pipeline: Row[]): Row[] {
    let rows = threads.map((row) => ({ ...row }));
    for (const stage of pipeline) {
      if (stage.$unionWith) {
        const sub = (stage.$unionWith as { pipeline?: Row[] }).pipeline ?? [];
        rows = [...rows, ...runThreadPipeline(sub)];
      }
      if (stage.$match)
        rows = rows.filter((row) => matches(row, stage.$match as Row));
      if (stage.$addFields) {
        rows = rows.map((row) => {
          const next = { ...row };
          for (const [key, expr] of Object.entries(stage.$addFields as Row)) {
            next[key] = evalExpr(row, expr);
          }
          return next;
        });
      }
      if (stage.$sort)
        rows = sortRows(rows, stage.$sort as Record<string, 1 | -1>);
      if (stage.$limit !== undefined)
        rows = rows.slice(0, stage.$limit as number);
    }
    return rows;
  }

  const messageModel = {
    collection: {
      createIndex: async (keys: unknown, opts?: unknown) => {
        messageIndexCalls.push(opts === undefined ? [keys] : [keys, opts]);
        return 'ok';
      },
    },
    find: (filter: Row = {}) =>
      query(() => messages.filter((row) => matches(row, filter))),
    findOne: async (filter: Row) => {
      if (hooks.messageFindOneReturnsNull) {
        hooks.messageFindOneReturnsNull = false;
        return null;
      }
      const row = messages.find((item) => matches(item, filter));
      return row ? hydrate(messages, row) : null;
    },
    create: async (doc: Row) => {
      const inbound = doc.direction === 'inbound';
      if (inbound) {
        const hook = hooks.beforeInboundCreate;
        hooks.beforeInboundCreate = undefined;
        hook?.();
      } else {
        const hook = hooks.beforeOutboundCreate;
        hooks.beforeOutboundCreate = undefined;
        hook?.();
      }
      const dup = messages.some(
        (row) =>
          row.channel === doc.channel &&
          row.provider_message_id === doc.provider_message_id,
      );
      if (dup) throw Object.assign(new Error('dup'), { code: 11000 });
      const row = { _id: new Types.ObjectId(), createdAt: new Date(), ...doc };
      messages.push(row);
      if (inbound) {
        const hook = hooks.afterInboundCreate;
        hooks.afterInboundCreate = undefined;
        hook?.();
      } else {
        const hook = hooks.afterOutboundCreate;
        hooks.afterOutboundCreate = undefined;
        hook?.();
      }
      return hydrate(messages, row);
    },
    updateOne: async (filter: Row, update: Row) => {
      const state = (update.$set as Row | undefined)?.delivery_state;
      if (
        hooks.failMessageStateWrite &&
        state === hooks.failMessageStateWrite
      ) {
        hooks.failMessageStateWrite = undefined;
        throw Object.assign(new Error('write failed'), { code: 91 });
      }
      const row = messages.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    findOneAndUpdate: async (filter: Row, update: Row) => {
      const row = messages.find((item) => matches(item, filter));
      if (!row) return null;
      applyUpdate(row, update);
      return hydrate(messages, row);
    },
  };

  const users = options?.users ?? [];
  const userModel = {
    findById: (id: string) => ({
      select: () => ({
        lean: async () =>
          users.find((row) => String(row._id) === String(id)) ?? null,
      }),
    }),
    find: (filter: { _id?: { $in?: unknown[] } }) => ({
      select: () => ({
        lean: async () => {
          const ids = new Set((filter._id?.$in ?? []).map((id) => String(id)));
          return users.filter((row) => ids.has(String(row._id)));
        },
      }),
    }),
    findOne: (filter: { id_line?: string }) => ({
      select: () => ({
        lean: async () =>
          users.find((row) => row.id_line === filter.id_line) ?? null,
      }),
    }),
  };
  const conversionModel = {
    findOne: () => ({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    }),
  };
  const missingOrderModel = { countDocuments: async () => 0 };

  const service = new SupportInboxService(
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
  );

  const seedThread = (over: Row = {}) => {
    const row: Row = {
      _id: new Types.ObjectId(),
      channel: 'line_oa',
      channel_user_id: `U-${randomUUID()}`,
      gogocash_user_id: null,
      linked_how: null,
      status: 'open',
      last_inbound_at: new Date(),
      last_message_at: new Date(),
      ...over,
    };
    threads.push(row);
    return row;
  };
  const seedMessage = (over: Row) => {
    const row: Row = {
      _id: new Types.ObjectId(),
      createdAt: new Date(),
      sent_by_admin_id: null,
      ...over,
    };
    messages.push(row);
    return row;
  };
  const ingestLine = (
    payload: unknown,
    ingestOptions?: Parameters<SupportInboxService['ingestLineWebhook']>[1],
  ) => {
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = createHmac('sha256', LINE_SECRET)
      .update(rawBody)
      .digest('base64');
    return service.ingestLineWebhook(
      { rawBody, signature, payload },
      ingestOptions,
    );
  };
  const ingestMessenger = (payload: unknown) => {
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', FB_SECRET)
      .update(rawBody)
      .digest('hex')}`;
    return service.ingestFacebookWebhook({ rawBody, signature, payload });
  };

  return {
    service,
    threadModel,
    threads,
    messages,
    hooks,
    threadIndexCalls,
    messageIndexCalls,
    seedThread,
    seedMessage,
    ingestLine,
    ingestMessenger,
  };
}
