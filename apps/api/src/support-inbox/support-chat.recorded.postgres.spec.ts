import { readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { INestApplication } from '@nestjs/common';

import type { RecordedRequest } from '../test-support/recorded-response';
import { SupportChatController } from './support-chat.controller';
import { PostgresSupportChatAdapter } from './support-chat.postgres.adapter';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import {
  seedMessageRow,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportInboxHttpApp,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedFullUserRow,
  seedMissionOrderRow,
  seedWithdrawRow,
  startSupportRecordedPgEnv,
  replaySupportHttpStep,
  type SupportHttpActorRef,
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

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const ACK_WINDOW_MS = 12 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64b0', n);
const threadId = (n: number) => hexId('64b1', n);
const messageId = (n: number) => hexId('64b2', n);
const itemId = (n: number) => hexId('64b3', n);

const MEMBER = memberId(1);
const OTHER_MEMBER = memberId(2);
const NEW_MEMBER = memberId(5);
const THREAD = 1;
const OTHER_THREAD = 2;

const clientId = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const providerId = (member: string, n: number) =>
  `in_app:${member}:${clientId(n)}`;

const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'support-chat',
);

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

const gate = createSupportRecordedPgGate('support-chat');
const describePostgres = gate.describePostgres;
const storeError = (what: string) => new Error(`the ${what} is down`);

describePostgres('SupportChatController (recorded postgres)', () => {
  jest.setTimeout(120_000);

  let env: SupportRecordedPgEnv;
  let app: INestApplication;
  const replayed = new Set<string>();
  const actor: SupportHttpActorRef = {
    current: { sub: MEMBER },
  };

  function baseThread(
    member: string,
    n: number,
    over: Record<string, unknown> = {},
  ) {
    return {
      _id: threadId(n),
      channel: 'in_app',
      channel_user_id: member,
      gogocash_user_id: member,
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: at(-60_000),
      messaging_window_ends_at: null,
      last_message_at: at(-60_000),
      member_last_read_at: null,
      member_last_read_id: null,
      staff_last_read_at: null,
      last_auto_ack_at: null,
      retain_until: at(730 * DAY_MS),
      createdAt: at(-3_600_000),
      updatedAt: at(-3_600_000),
      ...over,
    };
  }

  function msgRow(
    threadN: number,
    n: number,
    offsetMs: number,
    over: Record<string, unknown> = {},
  ) {
    return {
      _id: messageId(n),
      thread_id: threadId(threadN),
      channel: 'in_app',
      provider_message_id: `seed:${n}`,
      direction: 'inbound',
      body: `Seeded message ${n}`,
      sent_by_admin_id: null,
      kind: 'text',
      system_code: null,
      system_vars: null,
      topic: null,
      context: null,
      outcome: null,
      sender_display_name: null,
      delivery_kind: null,
      createdAt: at(offsetMs),
      updatedAt: at(offsetMs),
      ...over,
    };
  }

  const outbound = (over: Record<string, unknown> = {}) => ({
    direction: 'outbound',
    sent_by_admin_id: 'admin-7',
    sender_display_name: 'Synthetic Agent',
    delivery_kind: 'in_app',
    ...over,
  });

  async function seedWorld(): Promise<void> {
    await env.reset();
    await seedThreadRow(
      env.pool,
      baseThread(MEMBER, THREAD, { staff_last_read_at: at(-8_000) }),
    );
    await seedThreadRow(env.pool, baseThread(OTHER_MEMBER, OTHER_THREAD));
    const rows = [
      msgRow(THREAD, 1, -10_000),
      msgRow(THREAD, 2, -9_000, outbound()),
      msgRow(THREAD, 3, -8_000),
      msgRow(THREAD, 4, -8_000, outbound()),
      msgRow(THREAD, 5, -7_000, outbound({ delivery_state: 'pending' })),
      msgRow(THREAD, 6, -6_000, { delivery_state: 'sent' }),
      msgRow(THREAD, 7, -5_000, outbound({ delivery_state: 'failed' })),
      msgRow(
        THREAD,
        8,
        -4_000,
        outbound({
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: {},
          sent_by_admin_id: null,
          sender_display_name: null,
        }),
      ),
      msgRow(THREAD, 9, -3_001),
      msgRow(THREAD, 10, -3_000),
      msgRow(
        THREAD,
        11,
        -2_500,
        outbound({
          kind: 'system',
          system_code: 'closed',
          system_vars: {},
          sent_by_admin_id: null,
          sender_display_name: null,
        }),
      ),
      msgRow(THREAD, 12, -2_000, { kind: 'topic', topic: 'coupon' }),
      msgRow(THREAD, 13, -1_000, outbound()),
      msgRow(THREAD, 14, -1_000),
      msgRow(THREAD, 15, -500),
      msgRow(THREAD, 16, 0, outbound()),
      msgRow(OTHER_THREAD, 101, -9_500),
      msgRow(OTHER_THREAD, 102, -1_500, outbound()),
      msgRow(OTHER_THREAD, 103, 0),
    ];
    for (const r of rows) {
      await seedMessageRow(env.pool, r);
    }
  }

  async function arrangeStep(name: string): Promise<jest.SpyInstance[]> {
    const spies: jest.SpyInstance[] = [];
    const competitor = (member: string, n: number, body: string) =>
      msgRow(THREAD, 900 + n, -1_000, {
        provider_message_id: providerId(member, n),
        body,
        createdAt: at(-1_000),
      });

    switch (name) {
      case '01-list-flag-off':
        process.env.SUPPORT_CHAT_ENABLED = '0';
        await seedWorld();
        break;
      case '25-send-opens-the-first-thread': {
        await seedWorld();
        actor.current.sub = NEW_MEMBER;
        const origOpen =
          PostgresSupportInboxThreadAdapter.prototype.openMemberThread;
        spies.push(
          jest
            .spyOn(
              PostgresSupportInboxThreadAdapter.prototype,
              'openMemberThread',
            )
            .mockImplementationOnce(async function (
              this: PostgresSupportInboxThreadAdapter,
              ...args
            ) {
              const res = await origOpen.apply(this, args);
              const objectId = Types.ObjectId as unknown as { index: number };
              objectId.index = 0;
              return res;
            }),
        );
        break;
      }
      case '05-list-no-thread':
      case '06-list-owner-mismatch':
      case '61-read-with-no-thread':
      case '80-home-has-no-thread':
        await seedWorld();
        actor.current.sub = NEW_MEMBER;
        break;
      case '08-list-default-limit-reads-one-more':
        await env.reset();
        await seedThreadRow(env.pool, baseThread(MEMBER, THREAD));
        for (let i = 0; i < 32; i += 1) {
          await seedMessageRow(
            env.pool,
            msgRow(
              THREAD,
              i + 1,
              -40_000 + i * 1_000,
              i % 2 === 0 ? {} : outbound(),
            ),
          );
        }
        break;
      case '15-list-user-locale':
        await seedWorld();
        await seedFullUserRow(env.pool, {
          _id: MEMBER,
          id_firebase: 'recorded-member',
          locale: 'th',
          market: 'TH',
        });
        break;
      case '17-list-the-message-store-is-down':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'listMessagePage')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '18-list-after-the-first-read-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'listNewerMessages')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '19-list-the-thread-read-fails':
      case '75-read-the-thread-read-fails':
      case '84-home-the-thread-read-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'findMemberThread')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '27-send-the-same-request-again-replays':
        await seedWorld();
        await seedMessageRow(
          env.pool,
          msgRow(THREAD, 300, -2_000, {
            provider_message_id: providerId(MEMBER, 27),
            body: 'Replay me',
          }),
        );
        break;
      case '28-send-key-reused-with-other-text':
        await seedWorld();
        await seedMessageRow(
          env.pool,
          msgRow(THREAD, 300, -2_000, {
            provider_message_id: providerId(MEMBER, 28),
            body: 'The first words',
          }),
        );
        break;
      case '29-send-key-reused-with-another-kind':
        await seedWorld();
        await seedMessageRow(
          env.pool,
          msgRow(THREAD, 300, -2_000, {
            provider_message_id: providerId(MEMBER, 29),
            body: 'Topic: Coupon',
            kind: 'topic',
            topic: 'coupon',
          }),
        );
        break;
      case '30-send-key-held-by-another-thread':
        await seedWorld();
        await seedMessageRow(
          env.pool,
          msgRow(OTHER_THREAD, 300, -2_000, {
            provider_message_id: providerId(MEMBER, 30),
            body: 'Held elsewhere',
          }),
        );
        break;
      case '31-send-key-held-by-an-outbound-row':
        await seedWorld();
        await seedMessageRow(
          env.pool,
          msgRow(
            THREAD,
            300,
            -2_000,
            outbound({
              provider_message_id: providerId(MEMBER, 31),
              body: 'Held by staff',
            }),
          ),
        );
        break;
      case '34-send-a-missing-order-context':
        await seedWorld();
        await seedMissionOrderRow(env.pool, {
          _id: itemId(1),
          user_id: MEMBER,
          status: 'under_review',
          currency: 'THB',
          purchase_date: at(-2 * DAY_MS),
          offer_snapshot: { name: 'Synthetic Shop' },
          createdAt: at(-DAY_MS),
        });
        break;
      case '35-send-a-withdrawal-context':
        await seedWorld();
        await seedWithdrawRow(env.pool, {
          _id: itemId(2),
          user_id: MEMBER,
          status: 'paid',
          currency: 'THB',
          createdAt: at(-3 * DAY_MS),
        });
        break;
      case '36-send-a-context-of-another-member':
        await seedWorld();
        await seedMissionOrderRow(env.pool, {
          _id: itemId(3),
          user_id: OTHER_MEMBER,
          status: 'approved',
          currency: 'THB',
          createdAt: at(-DAY_MS),
        });
        break;
      case '39-send-refused-while-the-chat-is-blocked':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET support_block_present = TRUE,
               support_block_is_null = NULL,
               support_block_reason = $2,
               support_block_at = $3,
               support_block_by_admin_id = $4,
               support_block_by_label = $5
           WHERE id = $1`,
          [
            threadId(THREAD),
            'Synthetic block reason',
            at(-DAY_MS).toISOString(),
            'admin-7',
            'Synthetic Agent',
          ],
        );
        break;
      case '40-send-refused-while-the-chat-is-muted':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET support_blocked_until = $2, support_blocked_until_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(3_600_000).toISOString()],
        );
        break;
      case '41-send-the-daily-cap-is-reached':
        await env.reset();
        await seedThreadRow(env.pool, baseThread(MEMBER, THREAD));
        for (let i = 0; i < 200; i += 1) {
          await seedMessageRow(
            env.pool,
            msgRow(THREAD, i + 1, -DAY_MS + 60_000 + i * 1_000),
          );
        }
        break;
      case '42-send-one-under-the-daily-cap':
        await env.reset();
        await seedThreadRow(env.pool, baseThread(MEMBER, THREAD));
        for (let i = 0; i < 59; i += 1) {
          await seedMessageRow(
            env.pool,
            msgRow(THREAD, i + 1, -DAY_MS + 60_000 + i * 1_000),
          );
        }
        await seedMessageRow(env.pool, msgRow(THREAD, 500, -DAY_MS - 1_000));
        await seedMessageRow(env.pool, msgRow(THREAD, 501, -1_000, outbound()));
        break;
      case '43-send-a-concurrent-request-won-the-insert-and-it-replays':
      case '44-send-a-concurrent-request-won-with-other-text': {
        await seedWorld();
        const n = name.startsWith('43-') ? 43 : 44;
        const body = name.startsWith('43-') ? 'Same words' : 'The other words';
        const orig = PostgresSupportChatAdapter.prototype.insertMemberMessage;
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertMemberMessage')
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              ...args
            ) {
              await seedMessageRow(env.pool, competitor(MEMBER, n, body));
              return orig.apply(this, args);
            }),
        );
        break;
      }
      case '45-send-the-duplicate-winner-is-gone': {
        await seedWorld();
        const origInsert =
          PostgresSupportChatAdapter.prototype.insertMemberMessage;
        const origFind =
          PostgresSupportChatAdapter.prototype.findMessageByProviderId;
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertMemberMessage')
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              ...args
            ) {
              await seedMessageRow(
                env.pool,
                competitor(MEMBER, 45, 'Gone again'),
              );
              return origInsert.apply(this, args);
            }),
          jest
            .spyOn(
              PostgresSupportChatAdapter.prototype,
              'findMessageByProviderId',
            )
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              ...args
            ) {
              return origFind.apply(this, args);
            })
            .mockImplementationOnce(async () => null),
        );
        break;
      }
      case '46-send-the-insert-fails-for-another-reason':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertMemberMessage')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '47-send-the-first-read-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(
              PostgresSupportChatAdapter.prototype,
              'findMessageByProviderId',
            )
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '48-send-the-thread-was-erased-under-the-insert': {
        await seedWorld();
        const orig = PostgresSupportChatAdapter.prototype.insertMemberMessage;
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertMemberMessage')
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              ...args
            ) {
              const res = await orig.apply(this, args);
              await env.pool.query(
                'DELETE FROM support_threads WHERE id = $1',
                [threadId(THREAD)],
              );
              return res;
            }),
        );
        break;
      }
      case '49-send-the-thread-was-erased-and-the-delete-fails': {
        await seedWorld();
        const orig = PostgresSupportChatAdapter.prototype.insertMemberMessage;
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertMemberMessage')
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              ...args
            ) {
              const res = await orig.apply(this, args);
              await env.pool.query(
                'DELETE FROM support_threads WHERE id = $1',
                [threadId(THREAD)],
              );
              return res;
            }),
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'deleteMessage')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      }
      case '50-send-the-daily-cap-count-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(
              PostgresSupportChatAdapter.prototype,
              'countMemberMessagesSince',
            )
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '51-send-the-daily-cap-counts-a-message-exactly-a-day-old':
        await env.reset();
        await seedThreadRow(env.pool, baseThread(MEMBER, THREAD));
        for (let i = 0; i < 199; i += 1) {
          await seedMessageRow(
            env.pool,
            msgRow(THREAD, i + 1, -DAY_MS + 60_000 + i * 1_000),
          );
        }
        await seedMessageRow(env.pool, msgRow(THREAD, 500, -DAY_MS));
        break;
      case '52-send-text-reopens-a-closed-thread':
      case '53-send-a-topic-into-a-closed-thread-reopens-it-as-self-serve':
      case '54-send-that-answers-it-into-a-closed-thread-changes-nothing':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET status = 'closed',
               closed_at = $2, closed_at_is_null = NULL,
               closed_by_admin_id = 'admin-7', closed_by_admin_id_is_null = NULL,
               resolved_via = 'staff', resolved_via_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(-60_000).toISOString()],
        );
        break;
      case '55-send-the-open-write-fails':
      case '57-send-the-self-serve-write-fails':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET status = 'closed',
               closed_at = $2, closed_at_is_null = NULL,
               closed_by_admin_id = 'admin-7', closed_by_admin_id_is_null = NULL,
               resolved_via = 'staff', resolved_via_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(-60_000).toISOString()],
        );
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'applyMemberMessage')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '56-send-the-close-write-fails':
      case '58-send-the-stamp-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'applyMemberMessage')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '59-send-no-second-ack-inside-the-window':
        await seedWorld();
        await env.pool.query(
          'UPDATE support_threads SET last_auto_ack_at = $2, last_auto_ack_at_is_null = NULL WHERE id = $1',
          [threadId(THREAD), at(-3_600_000).toISOString()],
        );
        break;
      case '90-send-an-ack-exactly-at-the-cutoff-is-not-claimed':
        await seedWorld();
        await env.pool.query(
          'UPDATE support_threads SET last_auto_ack_at = $2, last_auto_ack_at_is_null = NULL WHERE id = $1',
          [threadId(THREAD), at(-ACK_WINDOW_MS).toISOString()],
        );
        break;
      case '91-send-an-ack-a-millisecond-before-the-cutoff-is-claimed':
        await seedWorld();
        await env.pool.query(
          'UPDATE support_threads SET last_auto_ack_at = $2, last_auto_ack_at_is_null = NULL WHERE id = $1',
          [threadId(THREAD), at(-ACK_WINDOW_MS - 1).toISOString()],
        );
        break;
      case '92-send-the-ack-claim-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'claimAutoAck')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '93-send-the-ack-insert-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertAutoReply')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      case '94-send-the-ack-is-already-stored': {
        await seedWorld();
        const orig = PostgresSupportChatAdapter.prototype.insertAutoReply;
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'insertAutoReply')
            .mockImplementationOnce(async function (
              this: PostgresSupportChatAdapter,
              reply,
            ) {
              await seedMessageRow(
                env.pool,
                msgRow(
                  THREAD,
                  950,
                  -500,
                  outbound({
                    provider_message_id: reply.providerMessageId,
                    body: 'An ack stored first',
                    kind: 'auto_reply',
                    system_code: 'ack',
                    system_vars: {},
                    sent_by_admin_id: null,
                    sender_display_name: null,
                  }),
                ),
              );
              return orig.call(this, reply);
            }),
        );
        break;
      }
      case '95-send-the-ack-thread-bump-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'extendThreadActivity')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '77-send-into-a-legacy-thread-with-no-times-and-no-version':
        await env.reset();
        await seedThreadRow(
          env.pool,
          baseThread(MEMBER, THREAD, {
            last_message_at: undefined,
            retain_until: undefined,
            member_last_read_at: undefined,
            member_last_read_id: undefined,
            staff_last_read_at: undefined,
            last_auto_ack_at: undefined,
          }),
        );
        break;
      case '96-send-refused-while-the-block-is-an-empty-object':
        await seedWorld();
        await env.pool.query(
          'UPDATE support_threads SET support_block_present = TRUE, support_block_is_null = NULL WHERE id = $1',
          [threadId(THREAD)],
        );
        break;
      case '97-send-the-thread-read-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(
              PostgresSupportInboxThreadAdapter.prototype,
              'openMemberThread',
            )
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '64-read-a-later-millisecond':
      case '65-read-a-later-id-in-the-same-millisecond':
      case '66-read-a-smaller-id-in-the-same-millisecond-moves-nothing':
      case '67-read-an-earlier-position-moves-nothing':
      case '68-read-the-same-position-again-moves-nothing':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = $3, member_last_read_id_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(-1_000).toISOString(), messageId(13)],
        );
        break;
      case '69-read-a-future-cursor-is-clamped-to-now':
        await seedWorld();
        break;
      case '70-read-a-clamped-cursor-after-a-position-at-now':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = $3, member_last_read_id_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), NOW.toISOString(), messageId(16)],
        );
        break;
      case '71-read-a-null-id-already-covers-the-millisecond':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = NULL, member_last_read_id_is_null = TRUE
           WHERE id = $1`,
          [threadId(THREAD), at(-1_000).toISOString()],
        );
        break;
      case '73-read-the-first-write-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'advanceReadPosition')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '74-read-the-second-write-fails':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = $3, member_last_read_id_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(-1_000).toISOString(), messageId(13)],
        );
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'advanceReadPosition')
            .mockRejectedValueOnce(storeError('thread store')),
        );
        break;
      case '81-home-counts-what-is-unread':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = $3, member_last_read_id_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), at(-6_000).toISOString(), messageId(6)],
        );
        break;
      case '82-home-answers-304-for-the-same-tag':
        await seedWorld();
        break;
      case '83-home-unread-stops-at-99':
        await env.reset();
        await seedThreadRow(env.pool, baseThread(MEMBER, THREAD));
        for (let i = 0; i < 101; i += 1) {
          await seedMessageRow(
            env.pool,
            msgRow(THREAD, i + 1, -DAY_MS + i * 1_000, outbound()),
          );
        }
        break;
      case '85-home-a-line-thread-is-not-the-members':
        await env.reset();
        await seedThreadRow(
          env.pool,
          baseThread(MEMBER, 9, { channel: 'line_oa' }),
        );
        await seedThreadRow(env.pool, baseThread(OTHER_MEMBER, OTHER_THREAD));
        break;
      case '86-home-a-thread-with-no-owner':
        await env.reset();
        await seedThreadRow(
          env.pool,
          baseThread(MEMBER, THREAD, { gogocash_user_id: null }),
        );
        break;
      case '87-home-unread-after-a-time-only-position':
      case '89-home-a-read-position-whose-id-is-stored-as-text':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET member_last_read_at = $2, member_last_read_at_is_null = NULL,
               member_last_read_id = NULL, member_last_read_id_is_null = TRUE
           WHERE id = $1`,
          [threadId(THREAD), at(-6_000).toISOString()],
        );
        break;
      case '98-home-an-owner-stored-as-text':
        await seedWorld();
        await env.pool.query(
          `UPDATE support_threads
           SET gogocash_user_id = $2, gogocash_user_id_kind = 'string', gogocash_user_id_is_null = NULL
           WHERE id = $1`,
          [threadId(THREAD), MEMBER],
        );
        break;
      case '88-home-the-unread-count-fails':
        await seedWorld();
        spies.push(
          jest
            .spyOn(PostgresSupportChatAdapter.prototype, 'countUnreadMessages')
            .mockRejectedValueOnce(storeError('message store')),
        );
        break;
      default:
        await seedWorld();
        break;
    }
    return spies;
  }

  beforeAll(async () => {
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    process.env.SUPPORT_CHAT_ENABLED = '1';
    delete process.env.SUPPORT_HOURS_JSON;
    env = await startSupportRecordedPgEnv('support_chat_rec');
    app = await createSupportInboxHttpApp(env.pool, {
      controllers: [SupportChatController],
      actor,
    });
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
    await app?.close();
    await env?.close();
    if (!gate.skipReason) {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    }
  }, 60_000);

  it.each(STEP_NAMES)('%s', async (name) => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    delete process.env.SUPPORT_HOURS_JSON;
    actor.current.sub = MEMBER;
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;

    const spies = await arrangeStep(name);
    const recorded = readRecordedJson<{ request: RecordedRequest }>(
      RECORDINGS_DIR,
      name,
    );
    try {
      await replaySupportHttpStep(
        app,
        RECORDINGS_DIR,
        name,
        recorded.request,
        replayed,
        { ignoreErrorBodyOn500: true },
      );
    } finally {
      for (const s of spies) s.mockRestore();
      process.env.SUPPORT_CHAT_ENABLED = '1';
      actor.current.sub = MEMBER;
    }
  });
});
