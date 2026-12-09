import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import type { INestApplication } from '@nestjs/common';

import type { RecordedRequest } from '../test-support/recorded-response';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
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
  startSupportRecordedPgEnv,
  replaySupportHttpStep,
  type SupportHttpActorRef,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const holder = globalThis as { __supportInboxRecordedUuid?: number };
      const n = (holder.__supportInboxRecordedUuid ?? 0) + 1;
      holder.__supportInboxRecordedUuid = n;
      const tail = n.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    },
  };
});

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
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEDUPE_WINDOW_MS = 2 * 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);
const DAY_AGO = new Date(NOW.getTime() - DAY_MS);
const DAY_AGO_PLUS_1_MS = new Date(NOW.getTime() - DAY_MS + 1);
const MID_BUCKET = new Date(NOW.getTime() + 90 * 1000);
const LATER_RETAIN = new Date('2029-11-15T05:00:00.000Z');

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);

const ACTOR = 'recorder-admin';
const LINE_USER = 'U-made-up-line';
const MESSENGER_USER = 'PSID-made-up';
const REPLY = 'made up reply';
const DERIVED = 'made up derived reply';
const FAILED_BODY = 'made up failed reply';
const OTHER_BODY = 'made up other reply';
const TWO_BACK_BODY = 'made up derived reply two buckets back';

const KEY_NEW = '11111111-1111-4111-8111-111111111111';
const KEY_PENDING = '22222222-2222-4222-8222-222222222222';
const KEY_SENT = '33333333-3333-4333-8333-333333333333';
const KEY_FAILED = '44444444-4444-4444-8444-444444444444';
const KEY_FAILED_NO_RETRY = '55555555-5555-4555-8555-555555555555';
const KEY_OTHER_BODY = '66666666-6666-4666-8666-666666666666';
const KEY_INBOUND = '77777777-7777-4777-8777-777777777777';
const KEY_OTHER_THREAD = '88888888-8888-4888-8888-888888888888';
const KEY_REREAD = '99999999-9999-4999-8999-999999999999';
const KEY_NO_STATE = '12121212-1212-4212-8212-121212121212';
const KEY_FAILED_DECOY = '19191919-1919-4919-8919-191919191919';
const KEY_LINE_RECLAIM = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const KEY_MSGR_RECLAIM = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const KEY_OTHER_ADMIN = '28282828-2828-4828-8828-282828282828';

const claimKey = (n: number, key: string) => `out:${threadId(n)}:${key}`;

function derivedReplyKey(
  id: string,
  actorId: string,
  text: string,
  bucket: number,
): string {
  const digest = createHash('sha256')
    .update(`${actorId}\n${text}`)
    .digest('hex')
    .slice(0, 32);
  return `out:${id}:auto:${digest}:${bucket}`;
}

const BUCKET = Math.floor(NOW.getTime() / DEDUPE_WINDOW_MS);
const PREVIOUS_DERIVED_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  DERIVED,
  BUCKET - 1,
);
const FIRST_DERIVED = 'made up first derived reply';
const PREVIOUS_FIRST_DERIVED_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  FIRST_DERIVED,
  BUCKET - 1,
);
const TWO_BUCKETS_BACK_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  TWO_BACK_BODY,
  BUCKET - 2,
);

const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'support-inbox-p9',
);

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

type Scope = { kind: string; countryCodes?: string[] };
const TH_ADMIN: Scope = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN: Scope = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_ADMIN: Scope = { kind: 'country', countryCodes: [] };

const SCOPE_OVERRIDES: Record<string, Scope> = {
  '37-thai-admin-sends-on-a-thai-member-chat': TH_ADMIN,
  '38-vietnam-admin-sends-on-a-thai-member-chat-is-404': VN_ADMIN,
  '39-empty-country-assignment-sends-on-a-linked-chat-is-404': NO_COUNTRY_ADMIN,
  '40-thai-admin-sends-on-an-unlinked-line-chat-is-404': TH_ADMIN,
  '72-thai-admin-sends-on-a-linked-line-chat-of-a-thai-member': TH_ADMIN,
};

type ProviderMode = 'block' | 'ok' | 'refuse' | 'conflict' | 'down';

const PROVIDER_OVERRIDES: Record<string, ProviderMode> = {
  '14-messenger-provider-refuses-and-the-claim-is-marked-failed': 'refuse',
  '15-messenger-provider-accepts-and-the-claim-is-marked-sent': 'ok',
  '17-line-provider-refuses-and-the-claim-is-marked-failed': 'refuse',
  '18-line-provider-accepts-and-the-claim-is-marked-sent': 'ok',
  '19-line-provider-409-with-a-retry-key-counts-as-sent': 'conflict',
  '20-line-provider-network-down-marks-the-claim-failed': 'down',
  '49-failed-line-claim-is-pushed-with-the-minted-retry-key': 'ok',
  '50-failed-messenger-claim-is-sent-with-the-claim-key': 'ok',
  '56-failed-mark-store-down-still-returns-the-provider-error': 'refuse',
  '59-messenger-chat-1-ms-under-24-hours-old-is-sent': 'ok',
  '60-line-chat-48-hours-old-is-sent': 'ok',
  '72-thai-admin-sends-on-a-linked-line-chat-of-a-thai-member': 'ok',
};

const ENV_OVERRIDES: Record<string, Record<string, string | undefined>> = {
  '11-in-app-disabled-is-409-before-a-claim': {
    SUPPORT_CHAT_ENABLED: undefined,
  },
  '14-messenger-provider-refuses-and-the-claim-is-marked-failed': {
    FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token',
  },
  '15-messenger-provider-accepts-and-the-claim-is-marked-sent': {
    FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token',
  },
  '17-line-provider-refuses-and-the-claim-is-marked-failed': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '18-line-provider-accepts-and-the-claim-is-marked-sent': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '19-line-provider-409-with-a-retry-key-counts-as-sent': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '20-line-provider-network-down-marks-the-claim-failed': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '49-failed-line-claim-is-pushed-with-the-minted-retry-key': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '50-failed-messenger-claim-is-sent-with-the-claim-key': {
    FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token',
  },
  '56-failed-mark-store-down-still-returns-the-provider-error': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '59-messenger-chat-1-ms-under-24-hours-old-is-sent': {
    FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token',
  },
  '60-line-chat-48-hours-old-is-sent': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
  '62-in-app-turned-off-after-the-claim-is-409-and-marks-it-failed': {
    SUPPORT_CHAT_ENABLED: '1',
  },
  '63-in-app-flag-set-to-true-is-off-and-409-before-a-claim': {
    SUPPORT_CHAT_ENABLED: 'true',
  },
  '72-thai-admin-sends-on-a-linked-line-chat-of-a-thai-member': {
    LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
  },
};

const ENV_BASE: Record<string, string | undefined> = {
  PUSH_ENABLED: undefined,
  LINE_MESSAGING_CHANNEL_TOKEN: undefined,
  FACEBOOK_PAGE_ACCESS_TOKEN: undefined,
  SUPPORT_CHAT_ENABLED: '1',
};

const gate = createSupportRecordedPgGate('support-inbox-p9');
const describePostgres = gate.describePostgres;

const storeError = (label: string) => () =>
  new Error(`made-up store error: ${label}`);

describePostgres(
  'AdminSupportInboxController p9 send & claim (recorded postgres)',
  () => {
    jest.setTimeout(120_000);

    let env: SupportRecordedPgEnv;
    let app: INestApplication;
    const replayed = new Set<string>();
    const actor: SupportHttpActorRef = {
      current: {
        sub: ACTOR,
        username: 'recorder@gogocash.co',
        role: 'superadmin',
        scope: { kind: 'hq' },
      },
    };

    let providerMode: ProviderMode = 'block';
    const realFetch = globalThis.fetch.bind(globalThis);

    function installProviderStandIn(): void {
      globalThis.fetch = (async (input: unknown) => {
        const rawUrl = typeof input === 'string' ? input : String(input);
        const qIdx = rawUrl.indexOf('?');
        const url = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
        const line = url.startsWith('https://api.line.me/');
        const facebook = url.startsWith('https://graph.facebook.com/');
        if (!line && !facebook) {
          throw new Error(`unexpected fetch ${url}`);
        }
        if (providerMode === 'block') {
          throw new Error(`unexpected provider call ${url}`);
        }
        if (providerMode === 'down') {
          throw new TypeError('made-up network down');
        }
        const status =
          providerMode === 'ok' ? 200 : providerMode === 'conflict' ? 409 : 500;
        return new Response('', { status });
      }) as typeof fetch;
    }

    function applyEnv(
      overrides?: Record<string, string | undefined>,
    ): Record<string, string | undefined> {
      const merged = { ...ENV_BASE, ...overrides };
      const saved: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(merged)) {
        saved[key] = process.env[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      return saved;
    }

    function restoreEnv(saved: Record<string, string | undefined>): void {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    async function seedWorld(): Promise<void> {
      await env.reset();

      const members = [
        {
          _id: memberId(1),
          market: 'TH',
          username: 'made-up-member-one',
          country: 'TH',
        },
        {
          _id: memberId(2),
          market: 'VN',
          username: 'made-up-member-two',
          country: 'VN',
        },
        {
          _id: memberId(7),
          market: 'TH',
          username: 'made-up-member-seven',
          country: 'TH',
        },
        {
          _id: memberId(9),
          market: 'TH',
          username: 'made-up-member-nine',
          country: 'TH',
        },
        {
          _id: memberId(16),
          market: 'TH',
          username: 'made-up-member-sixteen',
          country: 'TH',
        },
        {
          _id: memberId(17),
          market: 'TH',
          username: 'made-up-member-seventeen',
          country: 'TH',
        },
        {
          _id: memberId(19),
          market: 'TH',
          username: 'made-up-member-nineteen',
          country: 'TH',
          id_line: `${LINE_USER}-linked`,
        },
      ];
      for (const m of members) {
        await seedFullUserRow(env.pool, m);
      }

      const baseThread = (n: number, over: Record<string, unknown>) => ({
        _id: threadId(n),
        channel: 'in_app',
        channel_user_id: memberId(n),
        gogocash_user_id: null,
        linked_how: null,
        status: 'open',
        last_inbound_at: ago(20),
        messaging_window_ends_at: null,
        last_message_at: ago(20),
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
        retain_until: ago(-60 * 24 * 730),
        assigned_admin_id: null,
        createdAt: ago(60 * 24 * 7),
        updatedAt: ago(10),
        ...over,
      });

      const threads = [
        baseThread(9, {
          channel: 'in_app',
          channel_user_id: memberId(9),
          gogocash_user_id: memberId(9),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
        baseThread(1, {
          channel: 'in_app',
          channel_user_id: memberId(1),
          gogocash_user_id: memberId(1),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
        baseThread(2, {
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
        baseThread(3, {
          channel: 'messenger',
          channel_user_id: MESSENGER_USER,
          status: 'open',
          last_inbound_at: ago(60 * 48),
          last_message_at: ago(60 * 48),
        }),
        baseThread(4, {
          channel: 'messenger',
          channel_user_id: `${MESSENGER_USER}-open`,
          status: 'open',
          last_inbound_at: ago(60),
          last_message_at: ago(60),
        }),
        baseThread(5, {
          channel: 'in_app',
          channel_user_id: 'made-up-closed-user',
          status: 'closed',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
          closed_at: ago(10),
        }),
        baseThread(6, {
          channel: 'in_app',
          channel_user_id: 'made-up-later-retain',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
          retain_until: LATER_RETAIN,
        }),
        baseThread(8, {
          channel: 'fax',
          channel_user_id: 'made-up-fax-user',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
        baseThread(10, {
          channel: 'in_app',
          channel_user_id: 'made-up-waiting-user',
          status: 'waiting_customer',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
        baseThread(12, {
          channel: 'in_app',
          channel_user_id: 'made-up-held-already',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
          retain_until: LATER_RETAIN,
          updatedAt: NOW,
        }),
        baseThread(7, {
          channel: 'in_app',
          channel_user_id: memberId(7),
          gogocash_user_id: memberId(7),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(15),
          last_message_at: ago(15),
        }),
        baseThread(13, {
          channel: 'messenger',
          channel_user_id: `${MESSENGER_USER}-day-edge`,
          status: 'open',
          last_inbound_at: DAY_AGO,
          last_message_at: DAY_AGO,
        }),
        baseThread(14, {
          channel: 'messenger',
          channel_user_id: `${MESSENGER_USER}-day-inside`,
          status: 'open',
          last_inbound_at: DAY_AGO_PLUS_1_MS,
          last_message_at: DAY_AGO_PLUS_1_MS,
        }),
        baseThread(15, {
          channel: 'line_oa',
          channel_user_id: `${LINE_USER}-two-days`,
          status: 'open',
          last_inbound_at: ago(60 * 48),
          last_message_at: ago(60 * 48),
        }),
        baseThread(16, {
          channel: 'in_app',
          channel_user_id: memberId(16),
          gogocash_user_id: memberId(16),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(60 * 48),
          last_message_at: ago(60 * 48),
        }),
        baseThread(17, {
          channel: 'in_app',
          channel_user_id: memberId(17),
          gogocash_user_id: memberId(17),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(19),
        }),
        baseThread(18, {
          channel: 'messenger',
          channel_user_id: `${MESSENGER_USER}-page-reply`,
          status: 'open',
          last_inbound_at: ago(60 * 25),
          last_message_at: ago(60),
        }),
        baseThread(19, {
          channel: 'line_oa',
          channel_user_id: `${LINE_USER}-linked`,
          gogocash_user_id: memberId(19),
          linked_how: 'id_line',
          status: 'open',
          last_inbound_at: ago(20),
          last_message_at: ago(20),
        }),
      ];
      for (const t of threads) {
        await seedThreadRow(env.pool, t);
      }

      const baseMsg = (
        n: number,
        threadN: number,
        channel: string,
        over: Record<string, unknown>,
      ) => ({
        _id: messageId(n),
        thread_id: threadId(threadN),
        channel,
        provider_message_id: `msg-${n}`,
        direction: 'inbound',
        body: `made up message ${n}`,
        sent_by_admin_id: null,
        kind: 'text',
        delivery_kind: channel === 'in_app' ? 'in_app' : 'line_reply',
        delivery_state: 'sent',
        createdAt: ago(10),
        updatedAt: ago(10),
        ...over,
      });

      const outbound = (
        n: number,
        threadN: number,
        channel: string,
        key: string,
        over: Record<string, unknown>,
      ) =>
        baseMsg(n, threadN, channel, {
          provider_message_id: claimKey(threadN, key),
          direction: 'outbound',
          sent_by_admin_id: ACTOR,
          delivery_kind: channel === 'in_app' ? 'in_app' : 'line_push',
          ...over,
        });

      const messages = [
        baseMsg(31, 2, 'line_oa', {
          provider_message_id: PREVIOUS_FIRST_DERIVED_KEY,
          body: 'made up line row with the previous in-app key',
        }),
        baseMsg(1, 1, 'in_app', { body: 'made up member message on the chat' }),
        baseMsg(2, 2, 'line_oa', {
          provider_message_id: claimKey(1, KEY_NEW),
          body: 'made up line row with the in-app key',
        }),
        outbound(20, 1, 'in_app', KEY_PENDING, {
          body: REPLY,
          delivery_state: 'pending',
          provider_retry_key: '00000000-0000-4000-8000-000000000020',
        }),
        outbound(21, 1, 'in_app', KEY_SENT, {
          body: REPLY,
          delivery_state: 'sent',
          provider_retry_key: '00000000-0000-4000-8000-000000000021',
        }),
        outbound(19, 1, 'in_app', KEY_FAILED_DECOY, {
          body: 'made up other failed claim',
          delivery_state: 'failed',
          provider_retry_key: '00000000-0000-4000-8000-000000000019',
        }),
        outbound(22, 1, 'in_app', KEY_FAILED, {
          body: FAILED_BODY,
          delivery_state: 'failed',
          provider_retry_key: '00000000-0000-4000-8000-000000000022',
        }),
        outbound(23, 1, 'in_app', KEY_FAILED_NO_RETRY, {
          body: FAILED_BODY,
          delivery_state: 'failed',
        }),
        outbound(24, 1, 'in_app', KEY_OTHER_BODY, {
          body: OTHER_BODY,
          delivery_state: 'sent',
        }),
        baseMsg(25, 1, 'in_app', {
          provider_message_id: claimKey(1, KEY_INBOUND),
          direction: 'inbound',
          body: REPLY,
        }),
        outbound(26, 9, 'in_app', KEY_OTHER_THREAD, {
          provider_message_id: claimKey(1, KEY_OTHER_THREAD),
          body: REPLY,
          delivery_state: 'sent',
        }),
        outbound(27, 1, 'in_app', 'derived-placeholder', {
          provider_message_id: PREVIOUS_DERIVED_KEY,
          body: DERIVED,
          delivery_state: 'sent',
          provider_retry_key: '00000000-0000-4000-8000-000000000027',
        }),
        outbound(28, 1, 'in_app', KEY_NO_STATE, {
          body: REPLY,
          delivery_state: undefined,
        }),
        outbound(29, 2, 'line_oa', KEY_LINE_RECLAIM, {
          body: REPLY,
          delivery_state: 'failed',
        }),
        outbound(30, 4, 'messenger', KEY_MSGR_RECLAIM, {
          body: REPLY,
          delivery_state: 'failed',
          delivery_kind: 'messenger_send',
        }),
        baseMsg(32, 2, 'line_oa', {
          provider_message_id: claimKey(1, KEY_REREAD),
          body: 'made up line row with the re-read key',
        }),
        outbound(33, 1, 'in_app', 'derived-two-back-placeholder', {
          provider_message_id: TWO_BUCKETS_BACK_KEY,
          body: TWO_BACK_BODY,
          delivery_state: 'sent',
          provider_retry_key: '00000000-0000-4000-8000-000000000033',
        }),
        outbound(34, 1, 'in_app', KEY_OTHER_ADMIN, {
          body: REPLY,
          delivery_state: 'failed',
          sent_by_admin_id: 'made-up-earlier-admin',
          provider_retry_key: '00000000-0000-4000-8000-000000000034',
        }),
      ];
      for (const m of messages) {
        await seedMessageRow(env.pool, m);
      }
    }

    function arrangeStep(name: string): jest.SpyInstance[] {
      const spies: jest.SpyInstance[] = [];
      switch (name) {
        case '27-chat-erased-before-the-hold-is-404': {
          const orig = PostgresSupportInboxSendAdapter.prototype.holdThread;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxSendAdapter.prototype, 'holdThread')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await env.pool.query(
                  'DELETE FROM support_threads WHERE id = $1',
                  [threadId(1)],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '28-duplicate-insert-then-the-re-read-finds-the-winner': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.insertPendingClaim;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await seedMessageRow(env.pool, {
                  _id: messageId(80),
                  thread_id: threadId(1),
                  channel: 'in_app',
                  provider_message_id: claimKey(1, KEY_REREAD),
                  direction: 'outbound',
                  body: REPLY,
                  sent_by_admin_id: ACTOR,
                  kind: 'text',
                  delivery_kind: 'in_app',
                  delivery_state: 'pending',
                  provider_retry_key: '00000000-0000-4000-8000-000000000080',
                  createdAt: NOW,
                  updatedAt: NOW,
                });
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '29-duplicate-insert-then-the-re-read-finds-nothing-is-503':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockResolvedValueOnce({ outcome: 'duplicate' }),
          );
          break;
        case '30-claim-insert-store-down-is-500':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockRejectedValueOnce(storeError('claim insert')()),
          );
          break;
        case '31-claim-read-store-down-is-500':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxSendAdapter.prototype, 'findClaim')
              .mockRejectedValueOnce(storeError('claim read')()),
          );
          break;
        case '32-mark-sent-store-down-still-answers-sent':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'markClaimState',
              )
              .mockRejectedValueOnce(storeError('mark sent')()),
          );
          break;
        case '33-thread-last-message-write-down-still-answers-sent':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'noteReplyOnThread',
              )
              .mockRejectedValueOnce(storeError('last message')()),
          );
          break;
        case '34-thread-status-write-down-still-answers-sent':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'noteReplyOnThread',
              )
              .mockRejectedValueOnce(storeError('thread status')()),
          );
          break;
        case '35-failed-claim-lost-before-the-reclaim-answers-the-row-it-read': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.reclaimFailedClaim;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'reclaimFailedClaim',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await env.pool.query(
                  "UPDATE support_messages SET delivery_state = 'sent' WHERE id = $1",
                  [messageId(22)],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '46-status-changed-before-the-note-stays': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.noteReplyOnThread;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'noteReplyOnThread',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await env.pool.query(
                  "UPDATE support_threads SET status = 'closed' WHERE id = $1",
                  [threadId(1)],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '47-last-inbound-changed-before-the-note-keeps-the-status': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.noteReplyOnThread;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'noteReplyOnThread',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await env.pool.query(
                  'UPDATE support_threads SET last_inbound_at = $2 WHERE id = $1',
                  [threadId(1), ago(1).toISOString()],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '48-a-non-duplicate-claim-error-is-500':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockRejectedValueOnce(
                Object.assign(new Error('made-up write error'), {
                  code: '23514',
                }),
              ),
          );
          break;
        case '52-derived-lookup-store-down-is-500':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxSendAdapter.prototype, 'findClaim')
              .mockRejectedValueOnce(storeError('derived lookup')()),
          );
          break;
        case '53-hold-store-down-is-500':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxSendAdapter.prototype, 'holdThread')
              .mockRejectedValueOnce(storeError('hold')()),
          );
          break;
        case '54-re-read-store-down-is-500': {
          const origFind = PostgresSupportInboxSendAdapter.prototype.findClaim;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockResolvedValueOnce({ outcome: 'duplicate' }),
            jest
              .spyOn(PostgresSupportInboxSendAdapter.prototype, 'findClaim')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                return origFind.apply(this, args);
              })
              .mockRejectedValueOnce(storeError('claim re-read')()),
          );
          break;
        }
        case '55-reclaim-store-down-is-500':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'reclaimFailedClaim',
              )
              .mockRejectedValueOnce(storeError('reclaim')()),
          );
          break;
        case '56-failed-mark-store-down-still-returns-the-provider-error':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'markClaimState',
              )
              .mockRejectedValueOnce(storeError('mark failed')()),
          );
          break;
        case '62-in-app-turned-off-after-the-claim-is-409-and-marks-it-failed': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.insertPendingClaim;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'insertPendingClaim',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                delete process.env.SUPPORT_CHAT_ENABLED;
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '68-later-last-message-time-written-before-the-send-stays': {
          const orig =
            PostgresSupportInboxSendAdapter.prototype.noteReplyOnThread;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxSendAdapter.prototype,
                'noteReplyOnThread',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxSendAdapter,
                ...args
              ) {
                await env.pool.query(
                  'UPDATE support_threads SET last_message_at = $2, last_message_at_is_null = NULL WHERE id = $1',
                  [threadId(1), ago(-1).toISOString()],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        default:
          break;
      }
      return spies;
    }

    beforeAll(async () => {
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';
      env = await startSupportRecordedPgEnv('support_inbox_p9_rec');
      installProviderStandIn();
      app = await createSupportInboxHttpApp(env.pool, {
        controllers: [AdminSupportInboxController],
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
      globalThis.fetch = realFetch;
      jest.restoreAllMocks();
      jest.useRealTimers();
      await app?.close();
      await env?.close();
      if (!gate.skipReason) {
        assertAllStepsReplayed(RECORDINGS_DIR, replayed);
      }
    }, 60_000);

    it.each(STEP_NAMES)('%s', async (name) => {
      jest.setSystemTime(
        name === '65-derived-key-90-seconds-into-a-bucket-uses-that-bucket'
          ? MID_BUCKET
          : NOW,
      );
      await seedWorld();
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (
        globalThis as { __supportInboxRecordedUuid?: number }
      ).__supportInboxRecordedUuid = 0;
      actor.current.sub = ACTOR;
      actor.current.scope = SCOPE_OVERRIDES[name] ?? { kind: 'hq' };
      providerMode = PROVIDER_OVERRIDES[name] ?? 'block';
      const saved = applyEnv(ENV_OVERRIDES[name]);
      const spies = arrangeStep(name);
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
        restoreEnv(saved);
        actor.current.sub = ACTOR;
        actor.current.scope = { kind: 'hq' };
        providerMode = 'block';
      }
    });
  },
);
