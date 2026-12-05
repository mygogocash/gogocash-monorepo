import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { captureEveryLog } from '../test-support/capture-every-log';
import { queryReturning } from '../test-support/query-returning';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import type {
  SupportInboxMemberThread,
  SupportInboxThreadMessage,
  SupportInboxThreadPort,
} from './support-inbox-thread.port';
import { SupportInboxService } from './support-inbox.service';
import { encodeSupportCursor } from './support-paging';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 8: `SupportInboxService`'s thread views and chat writes on a STUB
 * thread port, so CI (which skips the replica-set specs) runs every branch
 * that reads a port answer: the member's own chat after a lost race (the
 * re-read, a winner gone, another member's chat), the closing line's catch (a
 * duplicate is not logged, any other failure is logged with its code and the
 * closure stands), the link's refusals, each conditional write that matched
 * nothing (already so, or the chat gone), the market scope, the paged view's
 * cursor and page cut, and each port failure on its own, passed unchanged.
 *
 * The chat itself is still read from the thread model (Part 9 moves it with
 * the staff reply and the snapshot, which read the stored document), so that
 * model answers `findById` and refuses anything else; every other model
 * refuses every call, so a write that bypasses the port fails here.
 *
 * It also carries the never-logged rule (#6780 review, L1) for the methods
 * this Part moves: all six Nest levels on the instance and on the static
 * `Logger`, `console` and both streams, on rows that hold a member's words,
 * a block reason and member ids.
 */

const hex = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = (n: number) => hex('64e9', n);
const MEMBER = (n: number) => hex('64e8', n);
const MESSAGE = (n: number) => hex('64ea', n);

const NOW = new Date('2026-11-15T05:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const RETENTION_MS = 730 * 24 * 60 * 60 * 1000;

/** What a member wrote, a block reason, a LINE id: none of it may reach a log. */
const MEMBER_WORDS = 'made up words about my late refund for order 2231';
const BLOCK_REASON = 'made up block reason naming the member';
const LINE_ID = 'U-made-up-line-sierra';

const HQ: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type Row = Record<string, unknown>;
type PortMethod = keyof SupportInboxThreadPort;
type PortCall = { method: PortMethod; args: unknown[] };

/** A stored chat as the thread model's `findById` answers it. */
function chat(n: number, over: Row = {}): Row {
  return {
    _id: new Types.ObjectId(THREAD(n)),
    channel: 'in_app',
    channel_user_id: MEMBER(n),
    gogocash_user_id: new Types.ObjectId(MEMBER(n)),
    linked_how: 'app_session',
    status: 'open',
    last_inbound_at: ago(30),
    closed_at: null,
    support_blocked_until: null,
    support_block: null,
    ...over,
  };
}

const lineChat = (n: number, over: Row = {}) =>
  chat(n, {
    channel: 'line_oa',
    channel_user_id: LINE_ID,
    gogocash_user_id: null,
    linked_how: null,
    ...over,
  });

function message(
  n: number,
  over: Partial<SupportInboxThreadMessage> = {},
): SupportInboxThreadMessage {
  return {
    _id: MESSAGE(n),
    direction: 'inbound',
    body: MEMBER_WORDS,
    createdAt: ago(n),
    ...over,
  };
}

/** A stand-in model: any call but those named is a write or read that bypassed the port. */
function refusing(name: string, allowed: Row = {}) {
  return new Proxy(allowed, {
    get: (target, property) => {
      if (property in target) return target[property as string];
      throw new Error(`${name}.${String(property)} bypassed the thread port`);
    },
  });
}

/** Builds the indexes a member write needs, so the ready check passes. */
const indexable = { createIndex: async () => 'ok' };

type World = {
  chats?: Row[];
  /** The chats every read after the first finds (a write another admin made since). */
  chatsLater?: Row[];
  /** Answers by method; a function is called with the call's arguments. */
  answers?: Partial<Record<PortMethod, unknown>>;
  /** A method that rejects with this. */
  failing?: Partial<Record<PortMethod, unknown>>;
  /** `findById` rejects with this, from the nth call on (default: every call). */
  chatReadFails?: { error: unknown; from?: number };
};

const DEFAULT_ANSWERS: Partial<Record<PortMethod, unknown>> = {
  listDeliveredMessages: [],
  listMessagePage: [],
  isMemberInMarkets: true,
  findMemberId: null,
  linkMember: true,
  openMemberThread: null,
  findMemberThread: null,
  closeThread: true,
  insertClosedLine: 'inserted',
  markStaffRead: undefined,
  setBlock: true,
  clearBlock: true,
  setTeamFlag: true,
  threadExists: true,
  setMuteUntil: undefined,
};

function world(given: World = {}) {
  const calls: PortCall[] = [];
  const chatReads: unknown[] = [];
  const port = Object.fromEntries(
    (Object.keys(DEFAULT_ANSWERS) as PortMethod[]).map((method) => [
      method,
      (...args: unknown[]) => {
        calls.push({ method, args });
        const failure = given.failing?.[method];
        if (failure !== undefined) return Promise.reject(failure);
        const answer =
          given.answers && method in given.answers
            ? given.answers[method]
            : DEFAULT_ANSWERS[method];
        return Promise.resolve(
          typeof answer === 'function' ? answer(...args) : answer,
        );
      },
    ]),
  );
  const threads = refusing('threads', {
    collection: indexable,
    findById: (id: unknown) => {
      chatReads.push(id);
      const failure = given.chatReadFails;
      if (failure && chatReads.length >= (failure.from ?? 1)) {
        return Promise.reject(failure.error);
      }
      const stored =
        chatReads.length > 1 && given.chatsLater
          ? given.chatsLater
          : (given.chats ?? []);
      const found = stored.find((row) => String(row._id) === String(id));
      return Promise.resolve(found ? { ...found } : null);
    },
  });
  const users = refusing('users', {
    findById: () => queryReturning({ country: 'th' }),
  });
  const conversions = refusing('conversions', {
    findOne: () => queryReturning(null),
  });
  const missingOrders = refusing('missingOrders', {
    countDocuments: () => Promise.resolve(0),
  });
  const list = {
    usernamesByUserId: async () => [],
    newestMessagePerThread: async () => [],
  };
  const service = new SupportInboxService(
    new MongoSupportInboxMemberAdapter(users as never),
    new MongoSupportInboxMemberRecordsAdapter(
      missingOrders as never,
      undefined as never,
      conversions as never,
    ),
    refusing('lineAck') as never,
    list as never,
    port as never,
    {} as never,
    new MongoSupportInboxStoreAdapter(
      threads as never,
      refusing('messages', { collection: indexable }) as never,
    ),
  );
  const of = (method: PortMethod) =>
    calls.filter((call) => call.method === method).map((call) => call.args);
  return { service, calls, chatReads, of };
}

const order = (calls: PortCall[]) => calls.map((call) => call.method);

describe('SupportInboxService thread reads and writes on a stub port (#6468 Part 8)', () => {
  describe('getOrCreateMemberThread', () => {
    it('opens the member chat with the id as given, the time and a retention 730 days on, and answers it', async () => {
      const opened: SupportInboxMemberThread = {
        _id: THREAD(1),
        gogocash_user_id: MEMBER(1),
      };
      const { service, calls, of } = world({
        answers: { openMemberThread: opened },
      });

      await expect(
        service.getOrCreateMemberThread(MEMBER(1), NOW),
      ).resolves.toBe(opened);
      expect(order(calls)).toEqual(['openMemberThread']);
      expect(of('openMemberThread')).toEqual([
        [
          {
            memberId: MEMBER(1),
            now: NOW,
            retainUntil: new Date(NOW.getTime() + RETENTION_MS),
          },
        ],
      ]);
    });

    it('reads the winner after a lost race, and answers it', async () => {
      const winner = { _id: THREAD(2), gogocash_user_id: MEMBER(1) };
      const { service, calls, of } = world({
        answers: { openMemberThread: 'duplicate', findMemberThread: winner },
      });

      await expect(
        service.getOrCreateMemberThread(MEMBER(1), NOW),
      ).resolves.toBe(winner);
      expect(order(calls)).toEqual(['openMemberThread', 'findMemberThread']);
      expect(of('findMemberThread')).toEqual([[MEMBER(1)]]);
    });

    it('is a 404 when the winner of a lost race is gone, or is another member chat', async () => {
      for (const winner of [
        null,
        { _id: THREAD(2), gogocash_user_id: MEMBER(9) },
        { _id: THREAD(2), gogocash_user_id: null },
      ]) {
        const { service } = world({
          answers: { openMemberThread: 'duplicate', findMemberThread: winner },
        });
        await expect(
          service.getOrCreateMemberThread(MEMBER(1), NOW),
        ).rejects.toThrow(new NotFoundException('Support thread not found.'));
      }
    });

    it('is a 404 when the chat under the key is another member chat, nobody chat, or none', async () => {
      for (const opened of [
        { _id: THREAD(1), gogocash_user_id: MEMBER(9) },
        { _id: THREAD(1), gogocash_user_id: null },
        null,
      ]) {
        const { service, calls } = world({
          answers: { openMemberThread: opened },
        });
        await expect(
          service.getOrCreateMemberThread(MEMBER(1), NOW),
        ).rejects.toThrow(new NotFoundException('Support thread not found.'));
        expect(order(calls)).toEqual(['openMemberThread']);
      }
    });

    it('opens under an id in capitals as given, then is a 404: the link is the id in lower case', async () => {
      const { service, of } = world({
        answers: {
          openMemberThread: { _id: THREAD(1), gogocash_user_id: MEMBER(1) },
        },
      });

      await expect(
        service.getOrCreateMemberThread(MEMBER(1).toUpperCase(), NOW),
      ).rejects.toThrow(NotFoundException);
      expect(of('openMemberThread')[0]).toEqual([
        expect.objectContaining({ memberId: MEMBER(1).toUpperCase() }),
      ]);
    });

    it('is a 404 before any port call for an id that is not 24 hex characters', async () => {
      const { service, calls } = world();

      await expect(
        service.getOrCreateMemberThread('not-a-member', NOW),
      ).rejects.toThrow(new NotFoundException('Support thread not found.'));
      expect(calls).toEqual([]);
    });

    it('passes a failure of the open on unchanged, with no read after it, and a failure of the read after a lost race', async () => {
      const refusal = Object.assign(new Error('made-up refusal'), {
        code: 11001,
      });
      const opening = world({ failing: { openMemberThread: refusal } });
      await expect(
        opening.service.getOrCreateMemberThread(MEMBER(1), NOW),
      ).rejects.toBe(refusal);
      expect(order(opening.calls)).toEqual(['openMemberThread']);

      const readFailure = new Error('made-up failure of the read');
      const reading = world({
        answers: { openMemberThread: 'duplicate' },
        failing: { findMemberThread: readFailure },
      });
      await expect(
        reading.service.getOrCreateMemberThread(MEMBER(1), NOW),
      ).rejects.toBe(readFailure);
    });
  });

  describe('closeThread', () => {
    it('closes an in-app chat, then stores its closing line under its key, and logs the close', async () => {
      const { service, calls, of } = world({ chats: [chat(1)] });
      const capture = captureEveryLog();
      try {
        await expect(
          service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
        ).resolves.toEqual({ ok: true, alreadyClosed: false, closedAt: NOW });
      } finally {
        capture.restore();
      }

      expect(order(calls)).toEqual(['closeThread', 'insertClosedLine']);
      expect(of('closeThread')).toEqual([
        [
          {
            threadId: THREAD(1),
            actorId: 'made-up-admin',
            now: NOW,
            retainUntil: new Date(NOW.getTime() + RETENTION_MS),
            stampLastMessage: true,
          },
        ],
      ]);
      expect(of('insertClosedLine')).toEqual([
        [
          {
            threadId: THREAD(1),
            providerMessageId: `sys:closed:${THREAD(1)}:${NOW.getTime()}`,
            body: expect.any(String),
            systemCode: 'closed',
            systemVars: { resolved_via: 'staff' },
          },
        ],
      ]);
      expect(capture.calls).toEqual([
        {
          via: 'Logger.prototype.log',
          args: ['support.thread_closed channel=in_app'],
        },
      ]);
    });

    it('closes a LINE chat without a closing line, and leaves its last message time alone', async () => {
      const { service, calls, of } = world({ chats: [lineChat(1)] });

      await service.closeThread(THREAD(1), 'made-up-admin', { now: NOW });

      expect(order(calls)).toEqual(['closeThread']);
      expect(of('closeThread')[0]).toEqual([
        expect.objectContaining({ stampLastMessage: false }),
      ]);
    });

    it('answers a closed chat as it is, with no write', async () => {
      const { service, calls } = world({
        chats: [chat(1, { status: 'closed', closed_at: ago(90) })],
      });

      await expect(
        service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
      ).resolves.toEqual({ ok: true, alreadyClosed: true, closedAt: ago(90) });
      expect(calls).toEqual([]);
    });

    it('reads the chat again after a close another admin won, and answers its time, with no line', async () => {
      const { service, calls, chatReads } = world({
        chats: [chat(1)],
        chatsLater: [chat(1, { status: 'closed', closed_at: ago(1) })],
        answers: { closeThread: false },
      });

      await expect(
        service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
      ).resolves.toEqual({ ok: true, alreadyClosed: true, closedAt: ago(1) });
      expect(chatReads).toEqual([THREAD(1), THREAD(1)]);
      expect(order(calls)).toEqual(['closeThread']);
    });

    it('logs nothing for a closing line stored already', async () => {
      const { service } = world({
        chats: [chat(1)],
        answers: { insertClosedLine: 'duplicate' },
      });
      const capture = captureEveryLog();
      try {
        await expect(
          service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
        ).resolves.toEqual({ ok: true, alreadyClosed: false, closedAt: NOW });
      } finally {
        capture.restore();
      }

      expect(capture.calls).toEqual([
        {
          via: 'Logger.prototype.log',
          args: ['support.thread_closed channel=in_app'],
        },
      ]);
    });

    it.each([
      [Object.assign(new Error('made-up refusal'), { code: 121 }), 'code=121'],
      [
        Object.assign(new Error('made-up refusal'), { code: 11001 }),
        'code=11001',
      ],
      [
        Object.assign(new Error('made-up refusal'), { code: '11000' }),
        'code=11000',
      ],
      [new Error('made-up failure'), 'code=unknown'],
    ])(
      'logs a closing line that failed (%#) with its code only, and the closure stands',
      async (failure, logged) => {
        const { service } = world({
          chats: [chat(1)],
          failing: { insertClosedLine: failure },
        });
        const capture = captureEveryLog();
        try {
          await expect(
            service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
          ).resolves.toEqual({ ok: true, alreadyClosed: false, closedAt: NOW });
        } finally {
          capture.restore();
        }

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [`support.close_line_write_failed ${logged}`],
          },
          {
            via: 'Logger.prototype.log',
            args: ['support.thread_closed channel=in_app'],
          },
        ]);
      },
    );

    it('passes a failure of the close on unchanged, with no line', async () => {
      const failure = new Error('made-up failure of the close');
      const { service, calls } = world({
        chats: [chat(1)],
        failing: { closeThread: failure },
      });

      await expect(
        service.closeThread(THREAD(1), 'made-up-admin', { now: NOW }),
      ).rejects.toBe(failure);
      expect(order(calls)).toEqual(['closeThread']);
    });
  });

  describe('linkThread', () => {
    it('refuses a user id that is no id before any read', async () => {
      const { service, calls, chatReads } = world({ chats: [lineChat(1)] });

      await expect(service.linkThread(THREAD(1), 'not-an-id')).rejects.toThrow(
        new BadRequestException('userId is invalid.'),
      );
      expect(calls).toEqual([]);
      expect(chatReads).toEqual([]);
    });

    it('is a 404 for a member who is not there, before the chat is read', async () => {
      const { service, of, chatReads } = world({ chats: [lineChat(1)] });

      await expect(service.linkThread(THREAD(1), MEMBER(5))).rejects.toThrow(
        new NotFoundException('User not found.'),
      );
      expect(of('findMemberId')).toEqual([[MEMBER(5)]]);
      expect(chatReads).toEqual([]);
    });

    it.each([
      ['an in-app chat', chat(1), 'THREAD_LINK_FORBIDDEN'],
      [
        'a chat linked already',
        lineChat(1, { gogocash_user_id: new Types.ObjectId(MEMBER(2)) }),
        'THREAD_ALREADY_LINKED',
      ],
      [
        'a chat linked by text',
        lineChat(1, { gogocash_user_id: MEMBER(2) }),
        'THREAD_ALREADY_LINKED',
      ],
    ])('refuses %s with no write', async (_name, stored, code) => {
      const { service, calls } = world({
        chats: [stored],
        answers: { findMemberId: MEMBER(5) },
      });

      await expect(
        service.linkThread(THREAD(1), MEMBER(5)),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code }) });
      expect(order(calls)).toEqual(['findMemberId']);
    });

    it('refuses a link the write found taken (another admin, or an erasure, came first)', async () => {
      const { service, calls } = world({
        chats: [lineChat(1)],
        answers: { findMemberId: MEMBER(5), linkMember: false },
      });

      await expect(service.linkThread(THREAD(1), MEMBER(5))).rejects.toThrow(
        ConflictException,
      );
      expect(order(calls)).toEqual(['findMemberId', 'linkMember']);
    });

    it('links the chat to the id the member read answered, then answers the thread view', async () => {
      const { service, calls, of } = world({
        chats: [lineChat(1)],
        answers: { findMemberId: MEMBER(5) },
      });

      const view = await service.linkThread(THREAD(1), MEMBER(5).toUpperCase());

      expect(order(calls)).toEqual([
        'findMemberId',
        'linkMember',
        'listDeliveredMessages',
      ]);
      expect(of('findMemberId')).toEqual([[MEMBER(5).toUpperCase()]]);
      expect(of('linkMember')).toEqual([
        [{ threadId: THREAD(1), memberId: MEMBER(5) }],
      ]);
      expect(view.thread.id).toBe(THREAD(1));
    });
  });

  describe('the market scope', () => {
    it('reads no member for head office', async () => {
      const { service, calls } = world({ chats: [chat(1)] });

      await service.assertThreadInScope(THREAD(1), HQ);

      expect(calls).toEqual([]);
    });

    it('reads the linked member, by the link as text, in the admin markets', async () => {
      const { service, of } = world({
        chats: [
          chat(1),
          lineChat(2, { gogocash_user_id: 'made-up-legacy-link' }),
        ],
      });

      await service.assertThreadInScope(THREAD(1), TH_ONLY);
      await service.assertThreadInScope(THREAD(2), TH_ONLY);

      expect(of('isMemberInMarkets')).toEqual([
        [{ memberId: MEMBER(1), countrySet: ['TH'] }],
        [{ memberId: 'made-up-legacy-link', countrySet: ['TH'] }],
      ]);
    });

    it('is a 404 for an unlinked chat with no member read, and for a member outside the markets', async () => {
      const unlinked = world({ chats: [lineChat(1)] });
      await expect(
        unlinked.service.assertThreadInScope(THREAD(1), TH_ONLY),
      ).rejects.toThrow(new NotFoundException('Support thread not found.'));
      expect(unlinked.calls).toEqual([]);

      const outside = world({
        chats: [chat(1)],
        answers: { isMemberInMarkets: false },
      });
      await expect(
        outside.service.getThread(THREAD(1), TH_ONLY),
      ).rejects.toThrow(new NotFoundException('Support thread not found.'));
      expect(order(outside.calls)).toEqual(['isMemberInMarkets']);
    });
  });

  describe('the thread views', () => {
    it('reads the delivered messages of the chat by its id, and shows them in the order read', async () => {
      const { service, of } = world({
        chats: [lineChat(1)],
        answers: {
          listDeliveredMessages: [message(30), message(20, { kind: null })],
        },
      });

      const view = await service.getThread(THREAD(1), HQ);

      expect(of('listDeliveredMessages')).toEqual([[THREAD(1)]]);
      expect(view.messages.map((row) => row.id)).toEqual([
        MESSAGE(30),
        MESSAGE(20),
      ]);
      expect(view.messages[1]).toMatchObject({
        kind: 'text',
        body: MEMBER_WORDS,
      });
    });

    it('reads one more message than the page, and cuts the page with a cursor at its oldest', async () => {
      const { service, of } = world({
        chats: [lineChat(1)],
        answers: {
          listMessagePage: [message(10), message(20), message(30)],
        },
      });

      const view = await service.getThreadPaged(THREAD(1), { limit: 2 }, HQ);

      expect(of('listMessagePage')).toEqual([
        [{ threadId: THREAD(1), before: undefined, limit: 3 }],
      ]);
      expect(view.messages.map((row) => row.id)).toEqual([
        MESSAGE(20),
        MESSAGE(10),
      ]);
      expect(view.next_before).toBe(encodeSupportCursor(ago(20), MESSAGE(20)));
    });

    it('answers no cursor when the oldest message on the page has no time, or there is no more', async () => {
      const noTime = world({
        chats: [lineChat(1)],
        answers: {
          listMessagePage: [
            message(10),
            message(20, { createdAt: undefined }),
            message(30),
          ],
        },
      });
      const last = world({
        chats: [lineChat(1)],
        answers: { listMessagePage: [message(10), message(20)] },
      });

      await expect(
        noTime.service.getThreadPaged(THREAD(1), { limit: 2 }, HQ),
      ).resolves.toMatchObject({ next_before: null });
      await expect(
        last.service.getThreadPaged(THREAD(1), { limit: 2 }, HQ),
      ).resolves.toMatchObject({ next_before: null });
    });

    it('passes the cursor as a time and an id, and refuses a bad one after the chat read and before the page read', async () => {
      const { service, of, chatReads } = world({ chats: [lineChat(1)] });
      const before = encodeSupportCursor(ago(40), MESSAGE(7));

      await service.getThreadPaged(THREAD(1), { before, limit: 5 }, HQ);
      expect(of('listMessagePage')).toEqual([
        [
          {
            threadId: THREAD(1),
            before: { at: ago(40), id: MESSAGE(7) },
            limit: 6,
          },
        ],
      ]);

      await expect(
        service.getThreadPaged(THREAD(1), { before: 'YWJj' }, HQ),
      ).rejects.toThrow(BadRequestException);
      expect(chatReads).toHaveLength(2);
      expect(of('listMessagePage')).toHaveLength(1);
    });
  });

  describe('read, flags, block and mute', () => {
    it('marks the chat read at the time given', async () => {
      const { service, of } = world({ chats: [chat(1)] });

      await service.markThreadRead(THREAD(1), { now: NOW });

      expect(of('markStaffRead')).toEqual([[{ threadId: THREAD(1), at: NOW }]]);
    });

    it.each([
      ['markThreadUnread', 'staff_marked_unread', true],
      ['setThreadFollowing', 'staff_following', false],
      ['setThreadAlertsMuted', 'staff_alerts_muted', true],
    ] as const)(
      '%s writes %s, and answers changed with no existence read when it changed',
      async (method, flag, value) => {
        const { service, calls, of } = world({ chats: [chat(1)] });

        const result =
          method === 'markThreadUnread'
            ? await service.markThreadUnread(THREAD(1))
            : await service[method](THREAD(1), value);

        expect(result).toEqual({ changed: true, gogocashUserId: MEMBER(1) });
        expect(of('setTeamFlag')).toEqual([
          [{ threadId: THREAD(1), flag, value }],
        ]);
        expect(order(calls)).toEqual(['setTeamFlag']);
      },
    );

    it('answers unchanged when the flag was so already, and 404 when the chat is gone since the read', async () => {
      const same = world({
        chats: [chat(1)],
        answers: { setTeamFlag: false, threadExists: true },
      });
      await expect(same.service.markThreadUnread(THREAD(1))).resolves.toEqual({
        changed: false,
        gogocashUserId: MEMBER(1),
      });
      expect(same.of('threadExists')).toEqual([[THREAD(1)]]);

      const gone = world({
        chats: [chat(1)],
        answers: { setTeamFlag: false, threadExists: false },
      });
      await expect(gone.service.markThreadUnread(THREAD(1))).rejects.toThrow(
        new NotFoundException('Support thread not found.'),
      );
    });

    it('blocks an in-app chat with the reason, the time and the admin, and answers the block', async () => {
      const { service, of } = world({ chats: [chat(1)] });

      await expect(
        service.blockThread(
          THREAD(1),
          BLOCK_REASON,
          { id: 'made-up-admin', label: 'made-up@example.invalid' },
          { now: NOW },
        ),
      ).resolves.toEqual({
        block: {
          reason: BLOCK_REASON,
          at: NOW,
          byLabel: 'made-up@example.invalid',
        },
        gogocashUserId: MEMBER(1),
      });
      expect(of('setBlock')).toEqual([
        [
          {
            threadId: THREAD(1),
            block: {
              reason: BLOCK_REASON,
              at: NOW,
              byAdminId: 'made-up-admin',
              byLabel: 'made-up@example.invalid',
            },
          },
        ],
      ]);
    });

    it('is a 404 when the block matched nothing, and a 409 with no write for a LINE chat', async () => {
      const gone = world({ chats: [chat(1)], answers: { setBlock: false } });
      await expect(
        gone.service.blockThread(THREAD(1), BLOCK_REASON, {
          id: 'a',
          label: 'l',
        }),
      ).rejects.toThrow(new NotFoundException('Support thread not found.'));

      const line = world({ chats: [lineChat(1)] });
      await expect(
        line.service.blockThread(THREAD(1), BLOCK_REASON, {
          id: 'a',
          label: 'l',
        }),
      ).rejects.toThrow(ConflictException);
      expect(line.calls).toEqual([]);
    });

    it('lifts a block (changed), finds none (unchanged), or finds the chat gone (404)', async () => {
      const lifted = world({ chats: [chat(1)] });
      await expect(lifted.service.unblockThread(THREAD(1))).resolves.toEqual({
        changed: true,
        gogocashUserId: MEMBER(1),
      });
      expect(order(lifted.calls)).toEqual(['clearBlock']);

      const none = world({
        chats: [chat(1)],
        answers: { clearBlock: false, threadExists: true },
      });
      await expect(none.service.unblockThread(THREAD(1))).resolves.toEqual({
        changed: false,
        gogocashUserId: MEMBER(1),
      });

      const gone = world({
        chats: [chat(1)],
        answers: { clearBlock: false, threadExists: false },
      });
      await expect(gone.service.unblockThread(THREAD(1))).rejects.toThrow(
        NotFoundException,
      );

      const line = world({ chats: [lineChat(1)] });
      await expect(line.service.unblockThread(THREAD(1))).rejects.toThrow(
        ConflictException,
      );
      expect(line.calls).toEqual([]);
    });

    it('stores the mute end it was given, and refuses a LINE chat or a bad time with no write', async () => {
      const until = new Date(NOW.getTime() + 60 * 60 * 1000);
      const muted = world({ chats: [chat(1)] });
      await expect(
        muted.service.muteThread(THREAD(1), until, { now: NOW }),
      ).resolves.toEqual({
        ok: true,
        supportBlockedUntil: until,
        changed: true,
        gogocashUserId: MEMBER(1),
      });
      expect(muted.of('setMuteUntil')).toEqual([
        [{ threadId: THREAD(1), until }],
      ]);

      const line = world({ chats: [lineChat(1)] });
      await expect(
        line.service.muteThread(THREAD(1), until, { now: NOW }),
      ).rejects.toThrow(ConflictException);
      const past = world({ chats: [chat(1)] });
      await expect(
        past.service.muteThread(THREAD(1), ago(1), { now: NOW }),
      ).rejects.toThrow(BadRequestException);
      expect([...line.calls, ...past.calls]).toEqual([]);
    });
  });

  describe('each failure on its own', () => {
    const failure = new Error('made-up store failure');
    const cases: Array<
      [PortMethod, Row[], (service: SupportInboxService) => Promise<unknown>]
    > = [
      [
        'listDeliveredMessages',
        [lineChat(1)],
        (s) => s.getThread(THREAD(1), HQ),
      ],
      [
        'listMessagePage',
        [lineChat(1)],
        (s) => s.getThreadPaged(THREAD(1), {}, HQ),
      ],
      [
        'isMemberInMarkets',
        [chat(1)],
        (s) => s.assertThreadInScope(THREAD(1), TH_ONLY),
      ],
      [
        'findMemberId',
        [lineChat(1)],
        (s) => s.linkThread(THREAD(1), MEMBER(5)),
      ],
      [
        'openMemberThread',
        [],
        (s) => s.getOrCreateMemberThread(MEMBER(1), NOW),
      ],
      [
        'closeThread',
        [chat(1)],
        (s) => s.closeThread(THREAD(1), 'a', { now: NOW }),
      ],
      [
        'markStaffRead',
        [chat(1)],
        (s) => s.markThreadRead(THREAD(1), { now: NOW }),
      ],
      [
        'setBlock',
        [chat(1)],
        (s) => s.blockThread(THREAD(1), BLOCK_REASON, { id: 'a', label: 'l' }),
      ],
      ['clearBlock', [chat(1)], (s) => s.unblockThread(THREAD(1))],
      ['setTeamFlag', [chat(1)], (s) => s.setThreadFollowing(THREAD(1), true)],
      [
        'setMuteUntil',
        [chat(1)],
        (s) => s.muteThread(THREAD(1), null, { now: NOW }),
      ],
    ];

    it.each(cases)(
      'passes a failure of %s on unchanged',
      async (method, chats, run) => {
        const { service } = world({
          chats,
          failing: { [method]: failure },
          answers: { findMemberId: MEMBER(5) },
        });
        await expect(run(service)).rejects.toBe(failure);
      },
    );

    it('passes a failure of linkMember, and of the existence read, on unchanged', async () => {
      const link = world({
        chats: [lineChat(1)],
        answers: { findMemberId: MEMBER(5) },
        failing: { linkMember: failure },
      });
      await expect(link.service.linkThread(THREAD(1), MEMBER(5))).rejects.toBe(
        failure,
      );

      const exists = world({
        chats: [chat(1)],
        answers: { setTeamFlag: false },
        failing: { threadExists: failure },
      });
      await expect(
        exists.service.setThreadFollowing(THREAD(1), true),
      ).rejects.toBe(failure);
    });
  });

  describe('logs', () => {
    it('logs no member words, block reason, member id or LINE id from any of these methods', async () => {
      const capture = captureEveryLog();
      try {
        const views = world({
          chats: [lineChat(1, { gogocash_user_id: MEMBER(2) }), chat(3)],
          answers: {
            listDeliveredMessages: [message(1)],
            listMessagePage: [message(1), message(2)],
            findMemberId: MEMBER(2),
            openMemberThread: { _id: THREAD(3), gogocash_user_id: MEMBER(3) },
          },
        });
        await views.service.getThread(THREAD(1), HQ);
        await views.service.getThreadPaged(THREAD(1), { limit: 1 }, HQ);
        await views.service.assertThreadInScope(THREAD(3), TH_ONLY);
        await views.service.getOrCreateMemberThread(MEMBER(3), NOW);
        await views.service.markThreadRead(THREAD(3), { now: NOW });
        await views.service.blockThread(THREAD(3), BLOCK_REASON, {
          id: 'made-up-admin',
          label: 'made-up@example.invalid',
        });
        await views.service.unblockThread(THREAD(3));
        await views.service.markThreadUnread(THREAD(3));
        await views.service.muteThread(
          THREAD(3),
          new Date(NOW.getTime() + 60_000),
          { now: NOW },
        );
        await views.service.closeThread(THREAD(3), 'made-up-admin', {
          now: NOW,
        });

        const failing = world({
          chats: [chat(3)],
          failing: {
            insertClosedLine: Object.assign(new Error(MEMBER_WORDS), {
              code: 121,
            }),
          },
        });
        await failing.service.closeThread(THREAD(3), 'made-up-admin', {
          now: NOW,
        });
      } finally {
        capture.restore();
      }

      const dump = capture.dump();
      for (const secret of [
        MEMBER_WORDS,
        BLOCK_REASON,
        MEMBER(2),
        MEMBER(3),
        LINE_ID,
      ]) {
        expect(dump).not.toContain(secret);
      }
      expect(capture.calls.map((call) => call.args)).toEqual([
        // The member's first chat builds the support indexes once.
        ['support.index_bootstrap result=ok'],
        ['support.thread_blocked channel=in_app'],
        ['support.thread_unblocked channel=in_app'],
        ['support.thread_muted channel=in_app'],
        ['support.thread_closed channel=in_app'],
        ['support.close_line_write_failed code=121'],
        ['support.thread_closed channel=in_app'],
      ]);
      expect(capture.writes).toEqual([]);
    });
  });
});
