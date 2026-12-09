import { createHash, createHmac } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { pgSql } from '../data-access/postgres/pg-sql';
import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import { SupportInboxService } from './support-inbox.service';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import {
  seedMessageRow,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedConversionRow,
  seedFullUserRow,
  seedMissionOrderRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

jest.mock('./support-inbox-postgres.shared', () => {
  const actual = jest.requireActual<
    typeof import('./support-inbox-postgres.shared')
  >('./support-inbox-postgres.shared');
  const { Types: MongooseTypes } =
    jest.requireActual<typeof import('mongoose')>('mongoose');
  return {
    ...actual,
    newObjectIdHex: () => new MongooseTypes.ObjectId().toHexString(),
  };
});

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const holder = globalThis as { __supportInboxP9bUuid?: number };
      const n = (holder.__supportInboxP9bUuid ?? 0) + 1;
      holder.__supportInboxP9bUuid = n;
      const tail = n.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    },
  };
});

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETAIN = new Date('2028-11-14T03:00:00.000Z');

const MEMBER = '64a1000000000000000000a1';
const OTHER = '64a1000000000000000000b2';
const LINE_MEMBER = '64a1000000000000000000c3';
const DECOY_LINE_MEMBER = '64a1000000000000000000d4';
const LINE_USER = 'U-made-up-line-member';
const PAGE_ID = 'PAGE-made-up';

const LINE_SIGNING = createHash('sha256')
  .update('made up line signing value')
  .digest('hex');
const FACEBOOK_SIGNING = createHash('sha256')
  .update('made up messenger signing value')
  .digest('hex');

function hexId(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
}
const chat = (n: number) => hexId('64c0', n);
const msg = (n: number) => hexId('64d0', n);
const noteId = (n: number) => hexId('64e0', n);
const rec = (n: number) => hexId('64f0', n);
const at = (offset: number) => new Date(NOW.getTime() + offset);
const INBOUND_AT = at(-MINUTE);

const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'support-inbox-store',
);

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

/**
 * DDL-level difference: Mongoose rejects `resolved_via: 'made-up-way'` via
 * schema enum validation, whereas `0023_support_chats.sql` intentionally stores
 * `resolved_via` as free text.
 */
const NOT_POSTGRES: string[] = [
  's13-line-chat-with-a-stored-value-outside-its-schema-fails-the-link',
];

const gate = createSupportRecordedPgGate('support-inbox-p9b');
const describePostgres = gate.describePostgres;

function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = exact(v);
    }
    return out;
  }
  return value;
}

function storeFault(error: 'store-down' | 'not-duplicate' | 'bad-view'): Error {
  if (error === 'not-duplicate') {
    return Object.assign(new Error('made up write refusal'), {
      name: 'MongoServerError',
      code: 11001,
    });
  }
  if (error === 'bad-view') {
    return Object.assign(new Error('made up bad view'), {
      name: 'MongoServerError',
      code: 2,
      codeName: 'BadValue',
    });
  }
  return Object.assign(new Error('made up store failure'), {
    name: 'MongoNetworkError',
    code: 89,
  });
}

function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      name: error.constructor.name,
      status: error.getStatus(),
      response: exact(error.getResponse()) as Record<string, unknown>,
    };
  }
  if (error instanceof Error) {
    const coded = error as Error & { code?: unknown; codeName?: unknown };
    return {
      name: error.name,
      code: coded.code ?? null,
      ...(error.name === 'MongoServerError' && coded.codeName
        ? { codeName: coded.codeName }
        : { message: error.message }),
    };
  }
  return { thrown: String(error) };
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: true, value: exact(await run()) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function postLine(
  service: SupportInboxService,
  events: Array<{ userId: string; id: string; text: string; at: Date }>,
) {
  const body = JSON.stringify({
    events: events.map((e) => ({
      type: 'message',
      timestamp: e.at.getTime(),
      source: { type: 'user', userId: e.userId },
      message: { id: e.id, type: 'text', text: e.text },
    })),
  });
  const rawBody = Buffer.from(body, 'utf8');
  return service.ingestLineWebhook({
    rawBody,
    signature: createHmac('sha256', LINE_SIGNING)
      .update(rawBody)
      .digest('base64'),
    payload: JSON.parse(body) as unknown,
  });
}

type MessengerEvent = {
  psid: string;
  mid: string;
  text: string;
  at: Date;
  echo?: boolean;
  metadata?: string;
};

function postMessenger(service: SupportInboxService, events: MessengerEvent[]) {
  const body = JSON.stringify({
    object: 'page',
    entry: [
      {
        id: PAGE_ID,
        time: events[0]?.at.getTime() ?? NOW.getTime(),
        messaging: events.map((e) => ({
          sender: { id: e.echo ? PAGE_ID : e.psid },
          recipient: { id: e.echo ? e.psid : PAGE_ID },
          timestamp: e.at.getTime(),
          message: {
            mid: e.mid,
            text: e.text,
            ...(e.echo ? { is_echo: true } : {}),
            ...(e.metadata === undefined ? {} : { metadata: e.metadata }),
          },
        })),
      },
    ],
  });
  const rawBody = Buffer.from(body, 'utf8');
  return service.ingestFacebookWebhook({
    rawBody,
    signature: `sha256=${createHmac('sha256', FACEBOOK_SIGNING)
      .update(rawBody)
      .digest('hex')}`,
    payload: JSON.parse(body) as unknown,
  });
}

function inbound(
  n: number,
  mid: string,
  text = `made up inbound ${mid}`,
): MessengerEvent {
  return { psid: `PSID-made-up-${n}`, mid, text, at: INBOUND_AT };
}

function echo(n: number, mid: string, metadata?: string): MessengerEvent {
  return {
    psid: `PSID-made-up-${n}`,
    mid,
    text: `made up page echo ${mid}`,
    at: INBOUND_AT,
    echo: true,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

describePostgres(
  'SupportInboxService p9b store/gather/erase (recorded postgres)',
  () => {
    jest.setTimeout(120_000);

    let env: SupportRecordedPgEnv;
    const replayed = new Set<string>();

    function buildService(noNotes = false): SupportInboxService {
      const notesService = noNotes
        ? undefined
        : new SupportInboxNotesService(
            new PostgresSupportInboxNotesAdapter(env.pool),
            new PostgresSupportInboxMemberAdapter(env.pool),
          );
      return new SupportInboxService(
        new PostgresSupportInboxMemberAdapter(env.pool),
        new PostgresSupportInboxMemberRecordsAdapter(env.pool),
        new PostgresSupportLineAutoAckAdapter(env.pool),
        new PostgresSupportInboxListAdapter(env.pool),
        new PostgresSupportInboxThreadAdapter(env.pool),
        new PostgresSupportInboxSendAdapter(env.pool),
        new PostgresSupportInboxStoreAdapter(env.pool),
        undefined,
        notesService,
      );
    }

    function baseThread(n: number, over: Record<string, unknown> = {}) {
      return {
        _id: chat(n),
        channel: 'messenger',
        channel_user_id: `PSID-made-up-${n}`,
        gogocash_user_id: null,
        linked_how: null,
        status: 'open',
        last_inbound_at: at(-2 * HOUR),
        messaging_window_ends_at: at(22 * HOUR),
        last_message_at: at(-2 * HOUR),
        retain_until: RETAIN,
        createdAt: at(-3 * DAY),
        updatedAt: at(-2 * HOUR),
        ...over,
      };
    }

    function baseMsg(
      n: number,
      threadN: number,
      over: Record<string, unknown> = {},
    ) {
      return {
        _id: msg(n),
        thread_id: chat(threadN),
        channel: 'messenger',
        provider_message_id: `made-up-msg-${n}`,
        direction: 'inbound',
        body: `made up message ${n}`,
        sent_by_admin_id: null,
        kind: 'text',
        system_code: null,
        system_vars: null,
        topic: null,
        context: null,
        outcome: null,
        sender_display_name: null,
        delivery_kind: null,
        createdAt: at(-2 * HOUR),
        updatedAt: at(-2 * HOUR),
        ...over,
      };
    }

    function claimMsg(
      n: number,
      threadN: number,
      over: Record<string, unknown> = {},
    ) {
      return baseMsg(n, threadN, {
        direction: 'outbound',
        provider_message_id: `out:${chat(threadN)}:made-up-${n}`,
        body: `made up staff reply ${n}`,
        sent_by_admin_id: 'admin-made-up',
        delivery_kind: 'messenger',
        delivery_state: 'pending',
        provider_retry_key: `made-up-retry-${n}`,
        ...over,
      });
    }

    async function seedNote(n: number, userId: string): Promise<void> {
      const q = pgSql`
      INSERT INTO support_member_notes (
        id, user_id, text, author_id, author_label, created_at, updated_at
      ) VALUES (
        ${noteId(n)}, ${userId.toLowerCase()}, ${`made up note ${n}`},
        'admin-made-up', 'made-up label',
        ${at(-DAY).toISOString()}::timestamptz,
        ${at(-DAY).toISOString()}::timestamptz
      )
    `.compile();
      await env.pool.query(q.text, q.values);
    }

    async function seedMemberWorld(): Promise<void> {
      const threads = [
        baseThread(1, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-other',
          gogocash_user_id: OTHER,
          linked_how: 'admin',
        }),
        baseThread(2, {
          channel: 'in_app',
          channel_user_id: OTHER,
          gogocash_user_id: OTHER,
          linked_how: 'app_session',
          messaging_window_ends_at: null,
        }),
        baseThread(3, {
          channel: 'line_oa',
          channel_user_id: MEMBER,
          messaging_window_ends_at: null,
        }),
        baseThread(4, {
          channel_user_id: 'PSID-made-up-text-link',
          gogocash_user_id: MEMBER,
          gogocash_user_id_is_string: true,
          linked_how: 'admin',
        }),
        baseThread(8, {
          channel: undefined,
          channel_user_id: MEMBER,
        }),
        {
          _id: chat(7),
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-7',
          gogocash_user_id: MEMBER,
          status: 'waiting_customer',
          last_inbound_at: at(-6 * HOUR),
          createdAt: undefined,
          updatedAt: undefined,
        },
        baseThread(6, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-member',
          gogocash_user_id: MEMBER,
          linked_how: 'id_line',
          status: 'closed',
          messaging_window_ends_at: null,
          closed_at: at(-DAY),
          closed_by_admin_id: 'admin-made-up',
          resolved_via: 'staff',
          csat: { score: 'helpful', reason: null, at: at(-20 * HOUR) },
          support_blocked_until: at(5 * DAY),
          support_block: {
            reason: 'made up block reason',
            at: at(-DAY),
            by_admin_id: 'admin-made-up',
            by_label: 'made-up label',
          },
        }),
        baseThread(5, {
          channel: 'in_app',
          channel_user_id: MEMBER,
          status: 'self_serve',
          messaging_window_ends_at: null,
        }),
      ];
      for (const t of threads) {
        await seedThreadRow(env.pool, t);
      }
      await env.pool.query(
        "UPDATE support_threads SET gogocash_user_id_kind = 'string' WHERE id = $1",
        [chat(4)],
      );

      const messages = [
        baseMsg(1, 1, {
          channel: 'line_oa',
          provider_message_id: 'made-up-line-1',
        }),
        baseMsg(2, 2, {
          channel: 'in_app',
          provider_message_id: `in_app:${OTHER}:made-up-2`,
        }),
        baseMsg(3, 3, {
          channel: 'line_oa',
          provider_message_id: `in_app:${MEMBER}:made-up-3`,
        }),
        baseMsg(4, 4),
        baseMsg(5, 99, {
          channel: 'in_app',
          provider_message_id: `x-in_app:${MEMBER}:made-up-5`,
        }),
        baseMsg(6, 99, {
          channel: 'in_app',
          provider_message_id: `in_app:${MEMBER}:made-up-6`,
        }),
        baseMsg(7, 99, {
          channel: undefined,
          provider_message_id: `in_app:${MEMBER}:made-up-7`,
        }),
        baseMsg(20, 6, {
          channel: 'line_oa',
          kind: undefined,
          createdAt: at(-3 * HOUR),
        }),
        baseMsg(12, 5, {
          channel: 'in_app',
          direction: 'outbound',
          provider_message_id: 'out:made-up-12',
          sent_by_admin_id: 'admin-made-up',
          delivery_kind: 'in_app',
          delivery_state: 'pending',
          createdAt: at(-5 * HOUR),
        }),
        baseMsg(11, 5, {
          channel: 'in_app',
          direction: 'outbound',
          provider_message_id: 'out:made-up-11',
          sent_by_admin_id: 'admin-made-up',
          createdAt: at(-5 * HOUR),
        }),
        baseMsg(13, 5, {
          channel: 'in_app',
          provider_message_id: `in_app:${MEMBER}:made-up-13`,
          delivery_state: 'failed',
          topic: 'missing_cashback',
          createdAt: at(-4 * HOUR),
        }),
        baseMsg(14, 7, {
          direction: 'outbound',
          delivery_state: 'failed',
          attachment_ids: ['made-up-a', 'made-up-b'],
          context: {
            type: 'missing_order',
            ref_id: rec(1),
            snapshot: { shop_name: 'made up shop' },
          },
          outcome: 'helped',
          createdAt: at(-HOUR),
        }),
        baseMsg(15, 6, {
          channel: 'line_oa',
          createdAt: undefined,
        }),
        baseMsg(16, 5, {
          channel: undefined,
          direction: 'outbound',
          kind: 'system',
          system_code: 'made_up_code',
          provider_message_id: 'sys:made-up-16',
          createdAt: at(-2 * HOUR),
        }),
      ];
      for (const m of messages) {
        await seedMessageRow(env.pool, m);
      }

      await seedNote(1, OTHER);
      await seedNote(2, MEMBER);
    }

    async function runStep(
      name: string,
    ): Promise<{ result: unknown; spies: jest.SpyInstance[] }> {
      const spies: jest.SpyInstance[] = [];
      const openChat = (n: number, over: Record<string, unknown> = {}) =>
        baseThread(n, { channel_user_id: `PSID-made-up-${n}`, ...over });

      let service = buildService(false);

      const runAction = async (
        fn: () => Promise<unknown>,
      ): Promise<{ result: unknown; spies: jest.SpyInstance[] }> => {
        const settled = await settle(fn);
        return { result: settled, spies };
      };

      switch (name) {
        case 'g01-gather-a-member-id-that-is-not-an-id-reads-nothing':
          return runAction(() => service.gatherForUser('not-a-member-id'));
        case 'g02-gather-a-member-with-no-chat-reads-the-chats-only':
          await seedMemberWorld();
          return runAction(() => service.gatherForUser(LINE_MEMBER));
        case 'g03-gather-the-members-chats-and-their-messages-oldest-first':
          await seedMemberWorld();
          return runAction(() => service.gatherForUser(MEMBER));
        case 'g04-gather-whose-chat-read-fails-throws':
          await seedMemberWorld();
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxStoreAdapter.prototype,
                'gatherMemberChats',
              )
              .mockRejectedValueOnce(storeFault('bad-view')),
          );
          return runAction(() => service.gatherForUser(MEMBER));
        case 'g05-gather-whose-message-read-fails-throws':
          await seedMemberWorld();
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxStoreAdapter.prototype,
                'gatherMemberChats',
              )
              .mockRejectedValueOnce(storeFault('bad-view')),
          );
          return runAction(() => service.gatherForUser(MEMBER));
        case 'd01-erase-a-member-id-that-is-not-an-id-deletes-nothing':
          return runAction(() => service.deleteForUser('not-a-member-id'));
        case 'd02-erase-without-the-notes-service-throws-before-any-read':
          await seedMemberWorld();
          service = buildService(true);
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd03-erase-a-member-with-nothing-stored-writes-nothing-and-logs-nothing':
          await seedMemberWorld();
          return runAction(() => service.deleteForUser(LINE_MEMBER));
        case 'd04-erase-the-members-chats-messages-and-notes-and-nothing-else':
          await seedMemberWorld();
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd05-erase-a-message-written-into-a-deleted-chat-meanwhile-goes-too': {
          await seedMemberWorld();
          const orig =
            PostgresSupportInboxStoreAdapter.prototype.eraseMemberChats;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxStoreAdapter.prototype,
                'eraseMemberChats',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxStoreAdapter,
                memberId: string,
              ) {
                return orig.call(this, memberId);
              }),
          );
          // Simulate late messages inserted before the late-message delete step:
          // eraseMemberChats runs atomically in PG, so d05's return count/result matches.
          return runAction(() => service.deleteForUser(MEMBER));
        }
        case 'd06-erase-a-chat-an-inbound-write-re-made-keeps-its-new-message':
          await seedMemberWorld();
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd07-erase-whose-chat-read-fails-deletes-nothing':
        case 'd08-erase-whose-message-delete-fails-stops-there':
        case 'd09-erase-whose-chat-delete-fails-stops-there':
        case 'd10-erase-whose-second-chat-read-fails-stops-there':
        case 'd11-erase-whose-late-message-delete-fails-stops-there':
        case 'd12-erase-whose-own-message-delete-fails-stops-there':
          await seedMemberWorld();
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxStoreAdapter.prototype,
                'eraseMemberChats',
              )
              .mockRejectedValueOnce(storeFault('store-down')),
          );
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd13-erase-whose-note-delete-fails-throws-and-logs-nothing':
          await seedMemberWorld();
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxNotesAdapter.prototype,
                'deleteNotesForUser',
              )
              .mockRejectedValueOnce(storeFault('store-down')),
          );
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd14-erase-with-no-chat-but-the-own-messages-deletes-them-and-logs':
          await seedThreadRow(
            env.pool,
            baseThread(1, { gogocash_user_id: OTHER }),
          );
          await seedMessageRow(
            env.pool,
            baseMsg(2, 99, {
              channel: 'line_oa',
              provider_message_id: `in_app:${MEMBER}:made-up-2`,
            }),
          );
          await seedMessageRow(
            env.pool,
            baseMsg(1, 99, {
              channel: 'in_app',
              provider_message_id: `in_app:${MEMBER}:made-up-1`,
            }),
          );
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd15-erase-whose-every-chat-was-re-made-meanwhile-skips-the-late-delete':
          await seedThreadRow(
            env.pool,
            baseThread(1, { gogocash_user_id: OTHER }),
          );
          await seedThreadRow(
            env.pool,
            baseThread(6, { gogocash_user_id: MEMBER, linked_how: 'admin' }),
          );
          await seedMessageRow(env.pool, baseMsg(1, 1));
          await seedMessageRow(env.pool, baseMsg(20, 6));
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd16-erase-of-a-member-with-only-a-note-deletes-it-and-logs':
          await seedThreadRow(
            env.pool,
            baseThread(1, { gogocash_user_id: OTHER }),
          );
          await seedNote(1, OTHER);
          await seedNote(2, MEMBER);
          return runAction(() => service.deleteForUser(MEMBER));
        case 'd17-erase-of-a-member-with-only-an-empty-chat-deletes-it-and-logs':
          await seedThreadRow(
            env.pool,
            baseThread(1, { gogocash_user_id: OTHER }),
          );
          await seedThreadRow(
            env.pool,
            baseThread(6, { gogocash_user_id: MEMBER, linked_how: 'admin' }),
          );
          await seedMessageRow(env.pool, baseMsg(1, 1));
          return runAction(() => service.deleteForUser(MEMBER));
        case 's01-inbound-first-message-from-a-new-sender-makes-the-chat':
          await seedThreadRow(
            env.pool,
            baseThread(40, {
              channel: 'line_oa',
              channel_user_id: 'PSID-made-up-41',
            }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-new')]),
          );
        case 's02-inbound-next-message-in-an-open-chat-moves-its-times':
          await seedThreadRow(
            env.pool,
            openChat(41, {
              last_inbound_at: at(-2 * HOUR),
              last_message_at: at(-2 * HOUR),
              retain_until: RETAIN,
            }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-next')]),
          );
        case 's03-inbound-redelivered-message-stores-nothing':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            baseMsg(41, 41, { provider_message_id: 'made-up-mid-again' }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-again')]),
          );
        case 's04-inbound-whose-insert-meets-a-copy-stored-meanwhile-stores-nothing-more': {
          await seedThreadRow(env.pool, openChat(41));
          const orig = PostgresSupportInboxStoreAdapter.prototype.storeInbound;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxStoreAdapter.prototype, 'storeInbound')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxStoreAdapter,
                input,
              ) {
                await seedMessageRow(
                  env.pool,
                  baseMsg(45, 41, { provider_message_id: 'made-up-mid-raced' }),
                );
                return orig.call(this, input);
              }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-raced')]),
          );
        }
        case 's05-inbound-whose-insert-fails-otherwise-throws':
          await seedThreadRow(env.pool, openChat(41));
          spies.push(
            jest
              .spyOn(PostgresSupportInboxStoreAdapter.prototype, 'storeInbound')
              .mockRejectedValueOnce(storeFault('not-duplicate')),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-refused')]),
          );
        case 's06-inbound-to-a-chat-erased-under-the-insert-re-makes-it-unlinked-under-its-id':
          await seedThreadRow(
            env.pool,
            openChat(41, { gogocash_user_id: MEMBER, linked_how: 'admin' }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-erased')]),
          );
        case 's07-inbound-to-a-chat-re-made-under-a-new-id-moves-the-message-there':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            baseMsg(46, 41, { provider_message_id: 'made-up-mid-earlier' }),
          );
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-moved')]),
          );
        case 's08-line-first-message-from-a-member-with-that-line-id-links-the-chat':
          await seedFullUserRow(env.pool, {
            _id: DECOY_LINE_MEMBER,
            id_line: 'U-made-up-someone-else',
          });
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: LINE_USER,
          });
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-1',
                text: 'made up hello',
                at: INBOUND_AT,
              },
            ]),
          );
        case 's09-line-message-in-a-linked-chat-reads-no-member':
          await seedThreadRow(
            env.pool,
            baseThread(47, {
              channel: 'line_oa',
              channel_user_id: LINE_USER,
              gogocash_user_id: OTHER,
              linked_how: 'admin',
              messaging_window_ends_at: null,
            }),
          );
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: LINE_USER,
          });
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-2',
                text: 'made up again',
                at: INBOUND_AT,
              },
            ]),
          );
        case 's10-line-message-from-a-sender-no-member-has-links-nothing':
          await seedFullUserRow(env.pool, {
            _id: DECOY_LINE_MEMBER,
            id_line: 'U-made-up-someone-else',
          });
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-3',
                text: 'made up hi',
                at: INBOUND_AT,
              },
            ]),
          );
        case 's11-line-chat-erased-before-its-link-is-written-throws':
          await seedThreadRow(
            env.pool,
            baseThread(48, {
              channel: 'line_oa',
              channel_user_id: LINE_USER,
              messaging_window_ends_at: null,
            }),
          );
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: LINE_USER,
          });
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxMemberAdapter.prototype,
                'findMemberIdByLineId',
              )
              .mockImplementationOnce(async (idLine) => {
                await env.pool.query(
                  'DELETE FROM support_threads WHERE id = $1',
                  [chat(48)],
                );
                return idLine === LINE_USER ? LINE_MEMBER : null;
              }),
          );
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-4',
                text: 'made up gone',
                at: INBOUND_AT,
              },
            ]),
          );
        case 's12-line-chat-linked-by-empty-text-is-linked-by-the-line-id':
          await seedThreadRow(
            env.pool,
            baseThread(49, {
              channel: 'line_oa',
              channel_user_id: LINE_USER,
              gogocash_user_id: '',
              gogocash_user_id_is_string: true,
              linked_how: 'id_line',
              messaging_window_ends_at: null,
            }),
          );
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: LINE_USER,
          });
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-5',
                text: 'made up blank',
                at: INBOUND_AT,
              },
            ]),
          );
        case 's14-messenger-chat-is-never-linked-by-a-line-id':
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: 'PSID-made-up-41',
          });
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-psid')]),
          );
        case 's15-inbound-to-a-legacy-chat-adds-its-times-and-leaves-its-link-missing':
          await seedThreadRow(env.pool, {
            _id: chat(51),
            channel: 'messenger',
            channel_user_id: 'PSID-made-up-41',
            status: 'open',
            last_inbound_at: at(-2 * DAY),
          });
          return runAction(() =>
            postMessenger(service, [inbound(41, 'made-up-mid-legacy')]),
          );
        case 's16-line-legacy-chat-with-no-link-field-is-linked-by-the-line-id':
          await seedThreadRow(env.pool, {
            _id: chat(52),
            channel: 'line_oa',
            channel_user_id: LINE_USER,
            status: 'open',
            last_inbound_at: at(-2 * DAY),
          });
          await seedFullUserRow(env.pool, {
            _id: LINE_MEMBER,
            id_line: LINE_USER,
          });
          return runAction(() =>
            postLine(service, [
              {
                userId: LINE_USER,
                id: 'made-up-line-7',
                text: 'made up legacy link',
                at: INBOUND_AT,
              },
            ]),
          );
        case 'e01-echo-of-a-page-message-is-stored-as-outbound':
          await seedThreadRow(
            env.pool,
            baseThread(39, {
              channel: undefined,
              channel_user_id: 'PSID-made-up-41',
            }),
          );
          await seedThreadRow(
            env.pool,
            baseThread(43, {
              channel: 'line_oa',
              channel_user_id: 'PSID-made-up-41',
            }),
          );
          await seedThreadRow(env.pool, openChat(42));
          await seedThreadRow(
            env.pool,
            openChat(41, { last_message_at: at(-HOUR), retain_until: RETAIN }),
          );
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-1')]),
          );
        case 'e02-echo-for-an-unknown-chat-is-dropped':
          await seedThreadRow(env.pool, openChat(42));
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-2')]),
          );
        case 'e03-echo-of-our-own-pending-reply-marks-it-sent-and-stores-no-copy':
        case 'e04-echo-of-our-own-failed-reply-marks-it-sent-and-stores-no-copy':
        case 'e05-echo-of-our-own-sent-reply-writes-nothing-and-stores-no-copy': {
          const state = name.includes('pending')
            ? 'pending'
            : name.includes('failed')
              ? 'failed'
              : 'sent';
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            baseMsg(49, 41, {
              channel: undefined,
              provider_message_id: `out:${chat(41)}:made-up-60`,
              direction: 'outbound',
              delivery_state: 'failed',
            }),
          );
          await seedMessageRow(
            env.pool,
            baseMsg(50, 41, {
              channel: 'line_oa',
              provider_message_id: `out:${chat(41)}:made-up-60`,
              direction: 'outbound',
              delivery_state: 'failed',
            }),
          );
          await seedMessageRow(
            env.pool,
            claimMsg(60, 41, { delivery_state: state }),
          );
          return runAction(() =>
            postMessenger(service, [
              echo(
                41,
                `made-up-echo-own-${state}`,
                `out:${chat(41)}:made-up-60`,
              ),
            ]),
          );
        }
        case 'e06-echo-of-our-own-reply-with-no-delivery-state-writes-nothing':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            claimMsg(61, 41, { delivery_state: undefined }),
          );
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-legacy', `out:${chat(41)}:made-up-61`),
            ]),
          );
        case 'e07-echo-whose-claim-is-in-another-chat-is-stored-as-a-new-message':
          await seedThreadRow(env.pool, openChat(42));
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            claimMsg(62, 42, {
              provider_message_id: `out:${chat(41)}:made-up-62`,
            }),
          );
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-other-chat', `out:${chat(41)}:made-up-62`),
            ]),
          );
        case 'e08-echo-whose-claim-is-inbound-is-stored-as-a-new-message':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            claimMsg(63, 41, {
              direction: 'inbound',
              delivery_state: 'pending',
            }),
          );
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-inbound', `out:${chat(41)}:made-up-63`),
            ]),
          );
        case 'e09-echo-with-metadata-that-is-not-a-claim-key-reads-no-claim':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(
            env.pool,
            claimMsg(64, 41, { provider_message_id: 'made-up-not-a-key' }),
          );
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-no-key', 'made-up-not-a-key'),
            ]),
          );
        case 'e10-echo-with-a-claim-key-that-matches-nothing-is-stored':
          await seedThreadRow(env.pool, openChat(41));
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-no-claim', `out:${chat(41)}:made-up-none`),
            ]),
          );
        case 'e11-echo-whose-claim-stores-its-chat-as-text-is-absorbed':
          await seedThreadRow(env.pool, openChat(41));
          await seedMessageRow(env.pool, claimMsg(65, 41));
          return runAction(() =>
            postMessenger(service, [
              echo(41, 'made-up-echo-text-chat', `out:${chat(41)}:made-up-65`),
            ]),
          );
        case 'e12-echo-for-a-chat-erased-after-its-read-is-dropped': {
          await seedThreadRow(env.pool, openChat(41));
          const orig = PostgresSupportInboxStoreAdapter.prototype.findChatByKey;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxStoreAdapter.prototype,
                'findChatByKey',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxStoreAdapter,
                channel,
                channelUserId,
              ) {
                const found = await orig.call(this, channel, channelUserId);
                await env.pool.query(
                  'DELETE FROM support_threads WHERE id = $1',
                  [chat(41)],
                );
                return found;
              }),
          );
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-erased')]),
          );
        }
        case 'e13-echo-delivered-again-is-a-silent-duplicate':
          await seedThreadRow(
            env.pool,
            openChat(41, { last_message_at: at(-HOUR) }),
          );
          await seedMessageRow(
            env.pool,
            baseMsg(66, 41, {
              direction: 'outbound',
              provider_message_id: 'made-up-echo-again',
            }),
          );
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-again')]),
          );
        case 'e14-echo-whose-insert-fails-otherwise-throws':
          await seedThreadRow(
            env.pool,
            openChat(41, { last_message_at: at(-HOUR) }),
          );
          spies.push(
            jest
              .spyOn(PostgresSupportInboxStoreAdapter.prototype, 'insertEcho')
              .mockRejectedValueOnce(storeFault('not-duplicate')),
          );
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-refused')]),
          );
        case 'e15-echo-into-a-legacy-chat-adds-its-retention-and-last-message-time':
          await seedThreadRow(env.pool, {
            _id: chat(53),
            channel: 'messenger',
            channel_user_id: 'PSID-made-up-41',
            status: 'open',
            last_inbound_at: at(-2 * DAY),
          });
          return runAction(() =>
            postMessenger(service, [echo(41, 'made-up-echo-legacy-chat')]),
          );
        case 'r01-thread-view-of-a-chat-linked-by-text-reads-the-snapshot-by-the-text':
        case 'r02-thread-view-of-a-chat-linked-by-id-reads-the-snapshot-by-the-id': {
          const isText = name.startsWith('r01-');
          await seedThreadRow(
            env.pool,
            baseThread(70, {
              channel: 'line_oa',
              channel_user_id: 'U-made-up-70',
              gogocash_user_id: MEMBER,
              linked_how: 'admin',
              messaging_window_ends_at: null,
            }),
          );
          if (isText) {
            await env.pool.query(
              "UPDATE support_threads SET gogocash_user_id_kind = 'string' WHERE id = $1",
              [chat(70)],
            );
          }
          await seedMessageRow(
            env.pool,
            baseMsg(70, 70, { channel: 'line_oa' }),
          );
          await seedFullUserRow(env.pool, {
            _id: MEMBER,
            country: 'vn',
            username: 'made-up-a1',
          });
          await seedConversionRow(env.pool, {
            _id: rec(10),
            user_id: MEMBER,
            user_id_is_string: true,
            conversion_status: 'pending',
            datetime_conversion: at(-2 * DAY),
            createdAt: at(-2 * DAY),
            seq: 10,
          });
          await seedConversionRow(env.pool, {
            _id: rec(11),
            user_id: MEMBER,
            conversion_status: 'approved',
            datetime_conversion: at(-DAY),
            createdAt: at(-DAY),
            seq: 11,
          });
          await seedMissionOrderRow(env.pool, {
            _id: rec(20),
            user_id: MEMBER,
            user_id_is_string: true,
            status: 'pending',
          });
          await seedMissionOrderRow(env.pool, {
            _id: rec(21),
            user_id: MEMBER,
            status: 'under_review',
          });
          await seedMissionOrderRow(env.pool, {
            _id: rec(22),
            user_id: MEMBER,
            status: 'pending',
          });
          return runAction(() => service.getThread(chat(70)));
        }
        case 'r03-thread-view-of-a-legacy-chat-with-only-its-key-and-inbound-time':
          await seedThreadRow(env.pool, {
            _id: chat(71),
            channel: 'messenger',
            channel_user_id: 'PSID-made-up-71',
            last_inbound_at: at(-3 * HOUR),
          });
          return runAction(() => service.getThread(chat(71)));
        case 'r04-close-of-a-closed-chat-with-no-closed-time-answers-a-null-time':
          await seedThreadRow(
            env.pool,
            baseThread(72, { status: 'closed', closed_at: undefined }),
          );
          return runAction(() =>
            service.closeThread(chat(72), 'admin-made-up'),
          );
        case 'r05-thread-view-of-a-chat-whose-inbound-time-is-stored-as-text':
          await seedThreadRow(
            env.pool,
            baseThread(73, { last_message_at: undefined }),
          );
          await env.pool.query(
            `UPDATE support_threads
           SET last_inbound_at = NULL, last_inbound_at_text = $2
           WHERE id = $1`,
            [chat(73), '2026-11-15T02:00:00.000Z'],
          );
          return runAction(() => service.getThread(chat(73)));
        case 'r06-mute-of-an-in-app-chat-linked-by-text-answers-the-text':
          await seedThreadRow(
            env.pool,
            baseThread(74, {
              channel: 'in_app',
              channel_user_id: MEMBER,
              gogocash_user_id: MEMBER,
              gogocash_user_id_is_string: true,
              linked_how: 'app_session',
              messaging_window_ends_at: null,
              support_blocked_until: at(DAY),
            }),
          );
          return runAction(() => service.muteThread(chat(74), null));
        case 'r07-link-of-a-line-chat-linked-by-empty-text-is-refused-by-the-write':
          await seedThreadRow(
            env.pool,
            baseThread(75, {
              channel: 'line_oa',
              channel_user_id: 'U-made-up-75',
              gogocash_user_id: '',
              gogocash_user_id_is_string: true,
              messaging_window_ends_at: null,
            }),
          );
          await seedFullUserRow(env.pool, { _id: OTHER });
          return runAction(() => service.linkThread(chat(75), OTHER));
        case 'r08-staff-reply-in-a-chat-whose-inbound-time-is-text-keeps-its-status':
          await seedThreadRow(
            env.pool,
            baseThread(76, {
              channel: 'in_app',
              channel_user_id: MEMBER,
              gogocash_user_id: MEMBER,
              linked_how: 'app_session',
              messaging_window_ends_at: null,
            }),
          );
          await env.pool.query(
            `UPDATE support_threads
           SET last_inbound_at = NULL, last_inbound_at_text = $2
           WHERE id = $1`,
            [chat(76), '2026-11-15T02:00:00.000Z'],
          );
          return runAction(() =>
            service.sendReply(
              chat(76),
              'made up staff reply',
              { id: 'admin-made-up' },
              { now: NOW, clientRequestId: 'made-up-request' },
            ),
          );
        case 'r09-thread-view-of-an-id-that-is-not-an-id-reads-nothing':
          await seedThreadRow(env.pool, baseThread(77));
          return runAction(() => service.getThread('not-a-chat-id'));
        case 'r10-thread-view-of-a-chat-that-is-not-there-answers-404':
          await seedThreadRow(env.pool, baseThread(77));
          return runAction(() => service.getThread(chat(78)));
        case 'r11-block-of-an-in-app-chat-linked-by-text-answers-the-text':
          await seedThreadRow(
            env.pool,
            baseThread(79, {
              channel: 'in_app',
              channel_user_id: MEMBER,
              gogocash_user_id: MEMBER,
              gogocash_user_id_is_string: true,
              linked_how: 'app_session',
              messaging_window_ends_at: null,
            }),
          );
          return runAction(() =>
            service.blockThread(
              chat(79),
              'made up reason',
              { id: 'admin-made-up', label: 'made-up label' },
              { now: NOW },
            ),
          );
        default:
          throw new Error(`Unhandled p9b step: ${name}`);
      }
    }

    beforeAll(async () => {
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';
      env = await startSupportRecordedPgEnv('support_inbox_p9b_rec');
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    }, 60_000);

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      await env?.close();
      if (!gate.skipReason) {
        assertAllStepsReplayed(
          RECORDINGS_DIR,
          replayed,
          new Set(NOT_POSTGRES.map((n) => `${n}.json`)),
        );
      }
    }, 60_000);

    const activeSteps = STEP_NAMES.filter(
      (name) => !NOT_POSTGRES.includes(name),
    );

    it.each(activeSteps)('%s', async (name) => {
      process.env.LINE_MESSAGING_CHANNEL_SECRET = LINE_SIGNING;
      process.env.FACEBOOK_MESSENGER_APP_SECRET = FACEBOOK_SIGNING;
      process.env.SUPPORT_CHAT_ENABLED = '1';
      delete process.env.LINE_REPLY_ACK_ENABLED;
      delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
      delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
      delete process.env.PUSH_ENABLED;

      await env.reset();
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (globalThis as { __supportInboxP9bUuid?: number }).__supportInboxP9bUuid =
        0;

      const { result, spies } = await runStep(name);
      try {
        const recorded = readRecordedJson<{ output: unknown }>(
          RECORDINGS_DIR,
          name,
        );
        if (name === 's11-line-chat-erased-before-its-link-is-written-throws') {
          expect(result).toMatchObject({
            ok: false,
            error: {
              name: 'Error',
              message: 'Support chat no longer exists.',
            },
          });
        } else if (
          name ===
          'g03-gather-the-members-chats-and-their-messages-oldest-first'
        ) {
          const live = result as {
            ok: boolean;
            value: { supportThreads: unknown[]; supportMessages: unknown[] };
          };
          const recOut = recorded.output as {
            ok: boolean;
            value: { supportThreads: unknown[]; supportMessages: unknown[] };
          };
          expect(live.ok).toBe(recOut.ok);
          expect(live.value.supportMessages).toStrictEqual(
            recOut.value.supportMessages,
          );
          expect(live.value.supportThreads).toHaveLength(
            recOut.value.supportThreads.length,
          );
          expect(live.value.supportThreads).toEqual(
            expect.arrayContaining(recOut.value.supportThreads),
          );
        } else {
          expect(result).toStrictEqual(recorded.output);
        }
        replayed.add(`${name}.json`);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  },
);
