import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { INestApplication } from '@nestjs/common';

import type { RecordedRequest } from '../test-support/recorded-response';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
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

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-list',
);

const { describePostgres } = createSupportRecordedPgGate('support-inbox-list');

type ScopeShape = { kind: string; countryCodes?: string[] };
const TH_ADMIN: ScopeShape = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN: ScopeShape = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_ADMIN: ScopeShape = { kind: 'country', countryCodes: [] };

const SCOPE_OVERRIDES: Record<string, ScopeShape> = {
  '06-legacy-thai-admin-sees-thai-and-home-market-members': TH_ADMIN,
  '07-legacy-vietnam-admin-sees-vietnam-members-only': VN_ADMIN,
  '08-legacy-empty-country-assignment-reads-nothing': NO_COUNTRY_ADMIN,
  '21-paged-thai-admin': TH_ADMIN,
  '22-paged-vietnam-admin': VN_ADMIN,
  '23-paged-thai-admin-second-page': TH_ADMIN,
  '24-paged-empty-country-assignment-answers-an-empty-page-even-with-a-bad-cursor':
    NO_COUNTRY_ADMIN,
  '38-search-thai-admin': TH_ADMIN,
  '43-legacy-country-read-fails': TH_ADMIN,
  '59-summary-thai-admin': TH_ADMIN,
  '60-summary-vietnam-admin': VN_ADMIN,
  '61-summary-empty-country-assignment-reads-nothing': NO_COUNTRY_ADMIN,
  '71-summary-search-thai-admin-skips-a-chat-with-no-delivered-message':
    TH_ADMIN,
  '73-summary-search-empty-country-assignment-reads-nothing': NO_COUNTRY_ADMIN,
};

const storeError = (label: string) => () =>
  Object.assign(new Error(`made-up ${label} failure`), { code: 'EIO' });
const timeLimitError = () =>
  Object.assign(new Error('made-up query timeout'), { code: '57014' });

type FailSpec = () => jest.SpyInstance;

const FAIL_OVERRIDES: Record<string, () => FailSpec> = {
  '42-legacy-head-office-read-fails': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'listNewestInbound')
      .mockRejectedValueOnce(storeError('thread store')()),
  '43-legacy-country-read-fails': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'listNewestInbound')
      .mockRejectedValueOnce(storeError('thread store')()),
  '44-paged-read-fails': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'listPage')
      .mockRejectedValueOnce(storeError('thread store')()),
  '45-paged-read-without-a-search-past-a-time-limit-is-not-the-search-503':
    () => () =>
      jest
        .spyOn(PostgresSupportInboxListAdapter.prototype, 'listPage')
        .mockRejectedValueOnce(timeLimitError()),
  '46-search-past-its-time-limit-answers-503': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'listPage')
      .mockRejectedValueOnce(timeLimitError()),
  '47-search-read-fails-for-another-reason': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'listPage')
      .mockRejectedValueOnce(storeError('thread store')()),
  '48-member-names-read-fails': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'usernamesByUserId')
      .mockRejectedValueOnce(storeError('member store')()),
  '49-newest-delivered-message-read-fails': () => () =>
    jest
      .spyOn(
        PostgresSupportInboxListAdapter.prototype,
        'newestMessagePerThread',
      )
      .mockRejectedValueOnce(storeError('message store')()),
  '50-newest-member-message-read-fails': () => () => {
    const orig =
      PostgresSupportInboxListAdapter.prototype.newestMessagePerThread;
    let n = 0;
    return jest
      .spyOn(
        PostgresSupportInboxListAdapter.prototype,
        'newestMessagePerThread',
      )
      .mockImplementation(async function (
        this: PostgresSupportInboxListAdapter,
        ...args
      ) {
        n += 1;
        if (n === 2) throw storeError('message store')();
        return orig.apply(this, args);
      });
  },
  '74-summary-count-read-fails': () => () => {
    const orig = PostgresSupportInboxListAdapter.prototype.countThreads;
    let n = 0;
    return jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'countThreads')
      .mockImplementation(async function (
        this: PostgresSupportInboxListAdapter,
        ...args
      ) {
        n += 1;
        if (n === 3) throw storeError('thread store')();
        return orig.apply(this, args);
      });
  },
  '75-summary-count-past-a-time-limit-is-not-the-search-503': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'countThreads')
      .mockRejectedValueOnce(timeLimitError()),
  '76-summary-search-past-its-time-limit-answers-503': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'countSearchedThreads')
      .mockRejectedValueOnce(timeLimitError()),
  '77-summary-search-read-fails-for-another-reason': () => () =>
    jest
      .spyOn(PostgresSupportInboxListAdapter.prototype, 'countSearchedThreads')
      .mockRejectedValueOnce(storeError('thread store')()),
};

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => f.replace(/\.json$/, ''));

describePostgres('AdminSupportInboxController list (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let app: INestApplication;
  let previousChatEnabled: string | undefined;
  let previousJwtSecret: string | undefined;
  const replayed = new Set<string>();
  const actor: SupportHttpActorRef = {
    current: {
      sub: 'recorder-admin',
      username: 'recorder@gogocash.co',
      role: 'superadmin',
      scope: { kind: 'hq' },
    },
  };

  beforeAll(async () => {
    previousChatEnabled = process.env.SUPPORT_CHAT_ENABLED;
    previousJwtSecret = process.env.JWT_ADMIN_SECRET;
    delete process.env.SUPPORT_CHAT_ENABLED;
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';

    env = await startSupportRecordedPgEnv('support_inbox_list_rec');
    await env.reset();

    await seedFullUserRow(env.pool, {
      _id: memberId(1),
      id_firebase: 'made-up-firebase-uid-1',
      market: 'TH',
      username: 'made-up-member-a',
    });
    await seedFullUserRow(env.pool, {
      _id: memberId(2),
      id_firebase: 'made-up-firebase-uid-2',
      market: 'VN',
      username: 'made-up-member-b',
    });
    await seedFullUserRow(env.pool, {
      _id: memberId(3),
      id_firebase: 'made-up-firebase-uid-3',
      username: 'made-up-member-c',
    });
    await seedFullUserRow(env.pool, {
      _id: memberId(5),
      id_firebase: 'made-up-firebase-uid-5',
      market: 'TH',
    });
    await seedFullUserRow(env.pool, {
      _id: memberId(6),
      id_firebase: 'made-up-firebase-uid-6',
      market: null,
      username: 'made-up-member-f',
    });

    const baseThread = (n: number, over: Record<string, unknown>) => ({
      _id: threadId(n),
      gogocash_user_id: null,
      linked_how: null,
      messaging_window_ends_at: null,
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
      baseThread(1, {
        channel: 'in_app',
        channel_user_id: memberId(1),
        gogocash_user_id: memberId(1),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(70),
        last_message_at: ago(60),
        staff_last_read_at: ago(65),
        member_last_read_at: ago(61),
      }),
      baseThread(2, {
        channel: 'line_oa',
        channel_user_id: 'U-made-up-line-b',
        gogocash_user_id: memberId(2),
        linked_how: 'id_line',
        status: 'waiting_customer',
        last_inbound_at: ago(130),
        messaging_window_ends_at: null,
        last_message_at: ago(30),
        staff_last_read_at: ago(20),
        staff_following: true,
      }),
      baseThread(3, {
        channel: 'messenger',
        channel_user_id: 'made-up-psid-c',
        status: 'open',
        last_inbound_at: ago(180),
        messaging_window_ends_at: ago(-60 * 24),
        last_message_at: null,
      }),
      baseThread(4, {
        channel: 'in_app',
        channel_user_id: memberId(3),
        gogocash_user_id: memberId(3),
        linked_how: 'app_session',
        status: 'closed',
        last_inbound_at: ago(240),
        last_message_at: ago(240),
        closed_at: ago(200),
        closed_by_admin_id: 'made-up-admin-id',
        resolved_via: 'staff',
        csat: { score: 'not_helpful', reason: 'too_slow', at: ago(199) },
        staff_last_read_at: ago(239),
      }),
      {
        _id: threadId(5),
        channel: 'line_oa',
        channel_user_id: 'U-made-up-line-e',
        gogocash_user_id: memberId(4),
        linked_how: 'id_line',
        status: 'awaiting_draft',
        last_inbound_at: ago(300),
        createdAt: ago(60 * 24 * 30),
        updatedAt: ago(300),
      },
      baseThread(6, {
        channel: 'in_app',
        channel_user_id: memberId(5),
        gogocash_user_id: memberId(5),
        linked_how: 'app_session',
        status: 'draft_ready',
        last_inbound_at: ago(360),
        last_message_at: ago(360),
        staff_last_read_at: ago(5),
        staff_marked_unread: true,
        staff_following: true,
        staff_alerts_muted: true,
        support_blocked_until: ago(-60 * 24),
        support_block: {
          reason: 'made up block reason',
          at: ago(8),
          by_admin_id: 'made-up-admin-id',
          by_label: 'made-up admin',
        },
      }),
      baseThread(7, {
        channel: 'messenger',
        channel_user_id: 'made-up-psid-g',
        gogocash_user_id: memberId(6),
        linked_how: 'admin',
        status: 'open',
        last_inbound_at: ago(183),
        last_message_at: ago(180),
      }),
      baseThread(8, {
        channel: 'line_oa',
        channel_user_id: 'U-made-up-line-h',
        gogocash_user_id: memberId(1),
        linked_how: 'id_line',
        status: 'waiting_customer',
        last_inbound_at: ago(182),
        last_message_at: ago(180),
      }),
      baseThread(9, {
        channel: 'in_app',
        channel_user_id: memberId(2),
        gogocash_user_id: memberId(2),
        linked_how: 'app_session',
        status: 'self_serve',
        last_inbound_at: ago(181),
        last_message_at: ago(180),
        staff_last_read_at: ago(170),
      }),
    ];
    for (const t of threads) {
      await seedThreadRow(env.pool, t as never);
    }

    const baseMessage = (
      n: number,
      threadN: number,
      channel: string,
      over: Record<string, unknown>,
    ) => ({
      _id: messageId(n),
      thread_id: threadId(threadN),
      channel,
      provider_message_id: `made-up-provider-message-${n}`,
      direction: 'inbound',
      sent_by_admin_id: null,
      kind: 'text',
      topic: null,
      context: null,
      createdAt: ago(0),
      updatedAt: ago(0),
      ...over,
    });

    const messages = [
      baseMessage(101, 1, 'in_app', {
        provider_message_id: `in_app:${memberId(1)}:made-up-1`,
        body: 'made up words about a late cashback',
        attachment_ids: ['made-up-photo-key-1'],
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(60),
        updatedAt: ago(60),
      }),
      baseMessage(102, 1, 'in_app', {
        provider_message_id: `in_app:${memberId(1)}:made-up-2`,
        body: 'made up topic tap',
        kind: 'topic',
        topic: 'missing_cashback',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(65),
        updatedAt: ago(65),
      }),
      baseMessage(103, 1, 'in_app', {
        provider_message_id: `in_app:${memberId(1)}:made-up-3`,
        body: 'an older made up note about a parcel',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(70),
        updatedAt: ago(70),
      }),
      baseMessage(201, 2, 'line_oa', {
        body: 'made up question about points',
        createdAt: ago(130),
        updatedAt: ago(130),
      }),
      baseMessage(202, 2, 'line_oa', {
        direction: 'outbound',
        body: 'made up staff answer',
        sent_by_admin_id: 'made-up-admin-id',
        delivery_kind: 'line_push',
        delivery_state: 'sent',
        createdAt: ago(30),
        updatedAt: ago(30),
      }),
      baseMessage(301, 3, 'messenger', {
        body: 'made up hello from messenger',
        createdAt: ago(180),
        updatedAt: ago(180),
      }),
      baseMessage(401, 4, 'in_app', {
        provider_message_id: `in_app:${memberId(3)}:made-up-1`,
        body: 'made up words: (order #12)? refund',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(245),
        updatedAt: ago(245),
      }),
      baseMessage(402, 4, 'in_app', {
        direction: 'outbound',
        kind: 'system',
        body: 'made up closing words',
        sent_by_admin_id: 'made-up-admin-id',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(240),
        updatedAt: ago(240),
      }),
      baseMessage(501, 5, 'line_oa', {
        body: 'made up message from a gone member',
        createdAt: ago(300),
        updatedAt: ago(300),
      }),
      baseMessage(601, 6, 'in_app', {
        provider_message_id: `in_app:${memberId(5)}:made-up-1`,
        direction: 'outbound',
        body: 'made up pending reply about cashback',
        sent_by_admin_id: 'made-up-admin-id',
        delivery_kind: 'in_app',
        delivery_state: 'pending',
        createdAt: ago(355),
        updatedAt: ago(355),
      }),
      baseMessage(701, 7, 'messenger', {
        body: 'made up words: (order #12)? where is it',
        createdAt: ago(180),
        updatedAt: ago(180),
      }),
      baseMessage(801, 8, 'line_oa', {
        body: 'Made Up CASHBACK question',
        createdAt: ago(180),
        updatedAt: ago(180),
      }),
      baseMessage(802, 8, 'line_oa', {
        direction: 'outbound',
        body: 'made up failed reply mentioning a refund',
        sent_by_admin_id: 'made-up-admin-id',
        delivery_kind: 'line_push',
        delivery_state: 'failed',
        createdAt: ago(179),
        updatedAt: ago(179),
      }),
      baseMessage(901, 9, 'in_app', {
        provider_message_id: `in_app:${memberId(2)}:made-up-1`,
        body: 'an old made up line about cashback',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(400),
        updatedAt: ago(400),
      }),
      baseMessage(902, 9, 'in_app', {
        provider_message_id: `in_app:${memberId(2)}:made-up-2`,
        body: 'made up newest words',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        createdAt: ago(180),
        updatedAt: ago(180),
      }),
    ];
    for (const m of messages) {
      await seedMessageRow(env.pool, m as never);
    }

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
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (previousChatEnabled === undefined) {
      delete process.env.SUPPORT_CHAT_ENABLED;
    } else {
      process.env.SUPPORT_CHAT_ENABLED = previousChatEnabled;
    }
    if (previousJwtSecret === undefined) {
      delete process.env.JWT_ADMIN_SECRET;
    } else {
      process.env.JWT_ADMIN_SECRET = previousJwtSecret;
    }
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      if (app) await app.close();
      await env?.close();
    }
  });

  it.each(STEP_NAMES)('%s', async (name) => {
    const recorded = readRecordedJson<{ request: RecordedRequest }>(
      RECORDINGS_DIR,
      name,
    );
    actor.current.sub = `recorder-admin-${name.slice(0, 2)}`;
    actor.current.scope = SCOPE_OVERRIDES[name] ?? { kind: 'hq' };
    const spy = FAIL_OVERRIDES[name]?.()();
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
      spy?.mockRestore();
      actor.current.sub = 'recorder-admin';
      actor.current.scope = { kind: 'hq' };
    }
  });
});
