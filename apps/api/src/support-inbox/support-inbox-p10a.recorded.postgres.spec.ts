import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { INestApplication } from '@nestjs/common';

import { pgSql } from '../data-access/postgres/pg-sql';
import type { RecordedRequest } from '../test-support/recorded-response';
import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { seedThreadRow } from './testing/support-inbox-postgres-harness';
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
const TWO_DAYS_AGO = ago(60 * 48);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64e0', n);
const threadId = (n: number) => hexId('64e1', n);
const noteId = (n: number) => hexId('64e3', n);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-p10a',
);

const { describePostgres } = createSupportRecordedPgGate('support-inbox-p10a');

const g = globalThis as unknown as {
  __p10aPgIdCounter?: number;
  __p10aPgUuidCounter?: number;
};
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const next = (g.__p10aPgUuidCounter ?? 0) + 1;
      g.__p10aPgUuidCounter = next;
      return `00000000-0000-4000-8000-${next.toString(16).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__p10aPgIdCounter ?? 0) + 1;
        g.__p10aPgIdCounter = next;
        return Buffer.from(
          `6af93c500102030405${next.toString(16).padStart(6, '0')}`,
          'hex',
        );
      }
      return actual.randomBytes(size);
    },
  };
});

type ScopeShape = { kind: string; countryCodes?: string[] };
const TH_ADMIN: ScopeShape = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN: ScopeShape = { kind: 'country', countryCodes: ['VN'] };

const SCOPE_OVERRIDES: Record<string, ScopeShape> = {
  'l12-thai-admin-reaches-a-thai-member': TH_ADMIN,
  'l13-thai-admin-reaches-a-member-with-no-market': TH_ADMIN,
  'l14-vietnam-admin-on-a-vietnam-member-chat-merged-into-a-thai-account':
    VN_ADMIN,
  'n01-thai-admin-reads-a-thai-member-notes': TH_ADMIN,
  'n02-thai-admin-on-a-vietnam-member-is-404': TH_ADMIN,
  'n03-thai-admin-reads-a-member-with-no-market': TH_ADMIN,
  'n04-vietnam-admin-on-a-member-with-no-market-is-404': VN_ADMIN,
  'n06-closed-account-asked-for-is-followed-to-the-kept-account': TH_ADMIN,
  'n07-vietnam-admin-on-a-closed-vietnam-account-of-a-thai-member-is-404':
    VN_ADMIN,
};

const memberErr = () => new Error('made-up member read failure');
const FAIL_OVERRIDES: Record<string, () => jest.SpyInstance> = {
  'l15-merge-link-read-down-is-500': () =>
    jest
      .spyOn(PostgresSupportInboxMemberAdapter.prototype, 'readMergeLink')
      .mockRejectedValueOnce(memberErr()),
  'l16-member-read-down-is-500': () =>
    jest
      .spyOn(
        PostgresSupportInboxMemberAdapter.prototype,
        'isLiveMemberInMarkets',
      )
      .mockRejectedValueOnce(memberErr()),
  'n08-member-read-down-is-500': () =>
    jest
      .spyOn(
        PostgresSupportInboxMemberAdapter.prototype,
        'findLiveMemberInMarkets',
      )
      .mockRejectedValueOnce(memberErr()),
  'n09-closed-account-read-down-is-500': () =>
    jest
      .spyOn(PostgresSupportInboxMemberAdapter.prototype, 'readClosedAccounts')
      .mockRejectedValueOnce(memberErr()),
  'n10-merge-link-read-down-is-500': () =>
    jest
      .spyOn(PostgresSupportInboxMemberAdapter.prototype, 'readMergeLink')
      .mockRejectedValueOnce(memberErr()),
  't03-country-read-down-is-500': () =>
    jest
      .spyOn(PostgresSupportInboxMemberAdapter.prototype, 'findMemberCountry')
      .mockRejectedValueOnce(memberErr()),
};

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => f.replace(/\.json$/, ''));

describePostgres('SupportInbox p10a (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let app: INestApplication;
  const replayed = new Set<string>();
  const actor: SupportHttpActorRef = {
    current: {
      sub: 'recorder-admin',
      username: 'recorder@gogocash.co',
      role: 'superadmin',
      scope: { kind: 'hq' },
    },
  };

  async function seedWorld(): Promise<void> {
    await env.reset();

    const members = [
      {
        _id: memberId(20),
        market: 'TH',
        country: 'TH',
        username: 'made-up-member-20',
      },
      {
        _id: memberId(1),
        market: 'TH',
        country: 'TH',
        username: 'made-up-member-1',
      },
      {
        _id: memberId(2),
        market: 'VN',
        country: 'VN',
        username: 'made-up-member-2',
      },
      { _id: memberId(3), country: 'TH', username: 'made-up-member-3' },
      {
        _id: memberId(4),
        market: 'TH',
        country: 'TH',
        anonymized_at: ago(60 * 24),
        username: 'made-up-member-4',
      },
      {
        _id: memberId(5),
        market: 'VN',
        country: 'VN',
        merged_into_user_id: memberId(6),
        username: 'made-up-member-5',
      },
      {
        _id: memberId(6),
        market: 'TH',
        country: 'TH',
        merged_account_ids: [memberId(5), memberId(21), memberId(22)],
        username: 'made-up-member-6',
      },
      {
        _id: memberId(21),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: memberId(1),
        username: 'made-up-member-21',
      },
      {
        _id: memberId(22),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: memberId(6),
        anonymized_at: ago(60 * 24),
        username: 'made-up-member-22',
      },
      {
        _id: memberId(7),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: 'made-up-pointer',
        username: 'made-up-member-7',
      },
      {
        _id: memberId(8),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: memberId(9),
        username: 'made-up-member-8',
      },
      {
        _id: memberId(9),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: memberId(8),
        username: 'made-up-member-9',
      },
      {
        _id: memberId(10),
        market: 'TH',
        country: 'TH',
        merged_into_user_id: memberId(99),
        username: 'made-up-member-10',
      },
      {
        _id: memberId(11),
        market: 'TH',
        country: 'TH',
        username: 'made-up-member-11',
      },
      {
        _id: memberId(12),
        market: 'TH',
        country: 'TH',
        username: 'made-up-member-12',
      },
      {
        _id: memberId(15),
        market: 'TH',
        country: '  th ',
        username: 'made-up-member-15',
      },
      {
        _id: memberId(16),
        market: 'TH',
        country: 42,
        username: 'made-up-member-16',
      },
    ];
    for (const m of members) {
      await seedFullUserRow(env.pool, m);
    }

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
      retain_until: ago(60),
      assigned_admin_id: null,
      createdAt: ago(60 * 24 * 7),
      updatedAt: ago(30),
      ...over,
    });
    const lateMessenger = (n: number, link: string | null) =>
      baseThread(n, {
        channel: 'messenger',
        channel_user_id: `PSID-made-up-${n}`,
        gogocash_user_id: link,
        linked_how: link === null ? null : 'admin',
        status: 'open',
        last_inbound_at: TWO_DAYS_AGO,
        last_message_at: TWO_DAYS_AGO,
      });
    const lineChat = (n: number, owner: number, minAgo: number) =>
      baseThread(n, {
        channel: 'line_oa',
        channel_user_id: `U-made-up-line-${n}`,
        gogocash_user_id: memberId(owner),
        linked_how: 'id_line',
        status: 'open',
        last_inbound_at: ago(minAgo),
        last_message_at: ago(minAgo),
      });

    const threads = [
      lateMessenger(1, memberId(1)),
      lateMessenger(2, memberId(11)),
      lateMessenger(3, memberId(12)),
      lateMessenger(4, 'made-up-text-link'),
      lateMessenger(5, memberId(1).toUpperCase()),
      lateMessenger(6, memberId(5)),
      lateMessenger(7, memberId(7)),
      lateMessenger(8, memberId(8)),
      lateMessenger(9, memberId(10)),
      lateMessenger(10, memberId(98)),
      lateMessenger(11, memberId(4)),
      lateMessenger(12, memberId(3)),
      lateMessenger(13, memberId(2)),
      lineChat(22, 20, 5),
      baseThread(23, {
        channel: 'messenger',
        channel_user_id: 'PSID-made-up-23',
        gogocash_user_id: memberId(11),
        linked_how: 'admin',
        status: 'open',
        last_inbound_at: ago(10),
        last_message_at: ago(10),
      }),
      lineChat(20, 11, 180),
      lineChat(21, 11, 60),
      baseThread(30, {
        channel: 'in_app',
        channel_user_id: memberId(6),
        gogocash_user_id: memberId(6),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
      baseThread(40, {
        channel: 'in_app',
        channel_user_id: memberId(15),
        gogocash_user_id: memberId(15),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      baseThread(41, {
        channel: 'in_app',
        channel_user_id: memberId(16),
        gogocash_user_id: memberId(16),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      baseThread(42, {
        channel: 'in_app',
        channel_user_id: memberId(1),
        gogocash_user_id: memberId(1),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      baseThread(43, {
        channel: 'in_app',
        channel_user_id: memberId(3),
        gogocash_user_id: memberId(3),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
      baseThread(44, {
        channel: 'in_app',
        channel_user_id: memberId(11),
        gogocash_user_id: memberId(11),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
    ];
    for (const t of threads) {
      await seedThreadRow(env.pool, t as never, {
        stringLinkIsText: t._id === threadId(5),
      });
    }

    const noteSpecs: Array<[number, number, number]> = [
      [20, 20, 5],
      [1, 1, 30],
      [2, 2, 30],
      [3, 3, 30],
      [5, 5, 50],
      [6, 6, 40],
      [21, 21, 45],
      [22, 22, 35],
    ];
    for (const [n, owner, minAgo] of noteSpecs) {
      const ts = ago(minAgo).toISOString();
      const q = pgSql`
        INSERT INTO support_member_notes (
          id, user_id, text, author_id, author_label, created_at, updated_at
        ) VALUES (
          ${noteId(n)}, ${memberId(owner)}, ${`made up note ${n}`},
          ${'made-up-earlier-admin'}, ${'earlier@gogocash.co'},
          ${ts}::timestamptz, ${ts}::timestamptz
        )
      `.compile();
      await env.pool.query(q.text, q.values);
    }
  }

  beforeAll(async () => {
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    process.env.SUPPORT_CHAT_ENABLED = '1';
    delete process.env.PUSH_ENABLED;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;

    env = await startSupportRecordedPgEnv('support_p10a_rec');
    app = await createSupportInboxHttpApp(env.pool, {
      controllers: [
        AdminSupportInboxController,
        AdminSupportInboxNotesController,
      ],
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
    delete process.env.JWT_ADMIN_SECRET;
    delete process.env.SUPPORT_CHAT_ENABLED;
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      if (app) await app.close();
      await env?.close();
    }
  });

  it.each(STEP_NAMES)('%s', async (name) => {
    await seedWorld();
    g.__p10aPgIdCounter = 0;
    g.__p10aPgUuidCounter = 0;
    actor.current.sub = 'recorder-admin';
    actor.current.scope = SCOPE_OVERRIDES[name] ?? { kind: 'hq' };
    const spy = FAIL_OVERRIDES[name]?.();
    const fetchSpy =
      name === 'l02-in-app-off-pushes-to-the-newest-line-chat'
        ? jest.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => '',
          } as Response)
        : undefined;
    if (
      name === 'l02-in-app-off-pushes-to-the-newest-line-chat' ||
      name === 'l03-in-app-off-and-no-line-chat-is-403'
    ) {
      delete process.env.SUPPORT_CHAT_ENABLED;
    }
    if (name === 'l02-in-app-off-pushes-to-the-newest-line-chat') {
      process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'made-up-line-token';
    }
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
      spy?.mockRestore();
      fetchSpy?.mockRestore();
      process.env.SUPPORT_CHAT_ENABLED = '1';
      delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
      actor.current.scope = { kind: 'hq' };
    }
  });
});
