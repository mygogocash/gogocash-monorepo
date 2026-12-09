import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { INestApplication } from '@nestjs/common';

import type { RecordedRequest } from '../test-support/recorded-response';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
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
  seedConversionRow,
  seedFullUserRow,
  seedMissionOrderRow,
  startSupportRecordedPgEnv,
  replaySupportHttpStep,
  type SupportHttpActorRef,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);
const inDays = (days: number) =>
  new Date(NOW.getTime() + days * 24 * 60 * MINUTE_MS).toISOString();

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);
const conversionId = (n: number) => hexId('64f3', n);
const missingOrderId = (n: number) => hexId('64f4', n);
const OTHER_TEXT_LINK = 'made-up-text-not-an-id';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-thread',
);

const { describePostgres } = createSupportRecordedPgGate(
  'support-inbox-thread',
);

const g = globalThis as unknown as {
  __threadPgIdCounter?: number;
  __threadPgUuidCounter?: number;
};
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const next = (g.__threadPgUuidCounter ?? 0) + 1;
      g.__threadPgUuidCounter = next;
      return `00000000-0000-4000-8000-${next.toString(16).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__threadPgIdCounter ?? 0) + 1;
        g.__threadPgIdCounter = next;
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
const NO_COUNTRY_ADMIN: ScopeShape = { kind: 'country', countryCodes: [] };

const SCOPE_OVERRIDES: Record<string, ScopeShape> = {
  '12-thai-admin-views-thai-member-chat': TH_ADMIN,
  '13-vietnam-admin-views-thai-member-chat-is-404': VN_ADMIN,
  '14-thai-admin-views-unlinked-chat-is-404-without-a-member-read': TH_ADMIN,
  '15-thai-admin-views-chat-of-a-member-who-is-gone-is-404': TH_ADMIN,
  '16-empty-country-assignment-views-linked-chat-is-404': NO_COUNTRY_ADMIN,
  '17-thai-admin-views-member-with-no-market': TH_ADMIN,
  '18-thai-admin-views-member-with-null-market': TH_ADMIN,
  '19-vietnam-admin-views-member-with-no-market-is-404': VN_ADMIN,
  '20-vietnam-admin-views-vietnam-member-chat': VN_ADMIN,
  '21-thai-admin-views-chat-linked-by-id-text': TH_ADMIN,
  '22-thai-admin-views-chat-linked-by-other-text-fails': TH_ADMIN,
  '32-paged-vietnam-admin-on-thai-member-chat-is-404': VN_ADMIN,
  '36-view-member-scope-read-fails': TH_ADMIN,
  '44-link-by-a-thai-admin-on-unlinked-chat-is-404': TH_ADMIN,
  '61-close-by-a-thai-admin': TH_ADMIN,
  '78-mute-by-a-vietnam-admin-on-thai-member-chat-is-404': VN_ADMIN,
  '103-block-by-a-thai-admin': TH_ADMIN,
  '104-block-by-an-empty-country-assignment-is-404': NO_COUNTRY_ADMIN,
};

const storeError = (label: string) => () =>
  Object.assign(new Error(`made-up ${label} failure`), { code: 'EIO' });
const codedError = (code: unknown) => () =>
  Object.assign(new Error(`made-up refusal (${String(code)})`), { code });

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => f.replace(/\.json$/, ''));

describePostgres(
  'AdminSupportInboxController thread (recorded postgres)',
  () => {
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

    async function seedWorld(includeSnapshotRows = false): Promise<void> {
      await env.reset();

      const members: Array<Parameters<typeof seedFullUserRow>[1]> = [
        {
          _id: memberId(1),
          market: 'TH',
          username: 'made-up-member-one',
          country: ' th ',
        },
        {
          _id: memberId(2),
          market: 'VN',
          username: 'made-up-member-two',
          country: 'VN',
        },
        { _id: memberId(3), username: 'made-up-member-three' },
        { _id: memberId(5), market: null, username: 'made-up-member-five' },
        { _id: memberId(6), market: 'TH', username: 'made-up-member-six' },
        {
          _id: memberId(7),
          market: 'TH',
          username: 'made-up-member-seven',
          country: 'TH',
        },
      ];
      if (includeSnapshotRows) {
        for (const n of [30, 31, 32, 33, 34]) {
          members.push({
            _id: memberId(n),
            market: 'TH',
            country: 'TH',
          });
        }
      }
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
          last_inbound_at: ago(20),
          last_message_at: ago(20),
          member_last_read_at: ago(50),
          staff_last_read_at: ago(40),
        }),
        baseThread(2, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-two',
          status: 'open',
          last_inbound_at: ago(90),
          last_message_at: ago(85),
        }),
        baseThread(3, {
          channel: 'messenger',
          channel_user_id: 'made-up-psid-three',
          gogocash_user_id: memberId(2),
          linked_how: 'admin',
          status: 'waiting_customer',
          last_inbound_at: ago(120),
          messaging_window_ends_at: ago(-60 * 20),
          last_message_at: ago(100),
        }),
        baseThread(4, {
          channel: 'in_app',
          channel_user_id: memberId(3),
          gogocash_user_id: memberId(3),
          linked_how: 'app_session',
          status: 'closed',
          last_inbound_at: ago(300),
          last_message_at: ago(200),
          closed_at: ago(200),
          closed_by_admin_id: 'made-up-closing-admin',
          resolved_via: 'staff',
          csat: { score: 'not_helpful', reason: 'too_slow', at: ago(190) },
        }),
        baseThread(5, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-five',
          gogocash_user_id: memberId(4),
          linked_how: 'id_line',
          status: 'open',
          last_inbound_at: ago(400),
          last_message_at: ago(400),
        }),
        baseThread(6, {
          channel: 'in_app',
          channel_user_id: memberId(5),
          gogocash_user_id: memberId(5),
          linked_how: 'app_session',
          status: 'awaiting_draft',
          last_inbound_at: ago(10),
          last_message_at: ago(10),
          staff_last_read_at: ago(5),
          support_blocked_until: new Date(inDays(2)),
          support_block: {
            reason: 'made up reason for the first block',
            at: ago(60),
            by_admin_id: 'made-up-blocking-admin',
            by_label: 'made-up-blocker@example.invalid',
          },
          staff_marked_unread: true,
          staff_following: true,
          staff_alerts_muted: true,
        }),
        baseThread(7, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-seven',
          gogocash_user_id: memberId(7),
          linked_how: 'admin',
          status: 'open',
          last_inbound_at: ago(500),
          last_message_at: ago(500),
        }),
        baseThread(8, {
          channel: 'messenger',
          channel_user_id: 'made-up-psid-eight',
          gogocash_user_id: OTHER_TEXT_LINK,
          linked_how: 'admin',
          status: 'open',
          last_inbound_at: ago(600),
          last_message_at: ago(600),
        }),
        {
          _id: threadId(9),
          channel: 'messenger',
          channel_user_id: 'made-up-psid-nine',
          last_inbound_at: ago(700),
        },
        baseThread(10, {
          channel: 'in_app',
          channel_user_id: memberId(6),
          gogocash_user_id: memberId(6),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(5),
          last_message_at: ago(5),
        }),
      ];
      for (const t of threads) {
        await seedThreadRow(env.pool, t as never, {
          stringLinkIsText: t._id === threadId(7),
        });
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
          provider_message_id: `in_app:${memberId(1)}:made-up-101`,
          body: 'made up question about a late cashback',
          createdAt: ago(60),
          updatedAt: ago(60),
        }),
        baseMessage(102, 1, 'in_app', {
          provider_message_id: `out:${threadId(1)}:made-up-102`,
          direction: 'outbound',
          body: 'made up staff answer',
          sent_by_admin_id: 'made-up-staff-admin',
          sender_display_name: 'Made Up Desk',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(55),
          updatedAt: ago(55),
        }),
        baseMessage(103, 1, 'in_app', {
          provider_message_id: `out:${threadId(1)}:made-up-103`,
          direction: 'outbound',
          body: 'made up reply still pending',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'in_app',
          delivery_state: 'pending',
          createdAt: ago(50),
          updatedAt: ago(50),
        }),
        baseMessage(104, 1, 'in_app', {
          provider_message_id: `out:${threadId(1)}:made-up-104`,
          direction: 'outbound',
          body: 'made up reply that failed',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'in_app',
          delivery_state: 'failed',
          createdAt: ago(45),
          updatedAt: ago(45),
        }),
        baseMessage(105, 1, 'in_app', {
          provider_message_id: 'sys:made-up-105',
          direction: 'outbound',
          body: 'made up system words',
          kind: 'system',
          system_code: 'closed',
          system_vars: { resolved_via: 'self_serve' },
          delivery_kind: 'in_app',
          createdAt: ago(40),
          updatedAt: ago(40),
        }),
        baseMessage(106, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-106`,
          body: '',
          kind: 'context',
          context: {
            type: 'missing_order',
            ref_id: missingOrderId(1),
            snapshot: {
              shop_name: 'Made Up Shop',
              source_status: 'pending',
              amount_minor: 12345,
              currency: 'THB',
              occurred_at: ago(60 * 24),
            },
          },
          createdAt: ago(35),
          updatedAt: ago(35),
        }),
        baseMessage(107, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-107`,
          body: '',
          kind: 'topic',
          topic: 'missing_cashback',
          createdAt: ago(30),
          updatedAt: ago(30),
        }),
        baseMessage(108, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-108`,
          body: 'made up photo caption',
          attachment_ids: ['made-up-attachment-key-1'],
          createdAt: ago(25),
          updatedAt: ago(25),
        }),
        baseMessage(109, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-109`,
          body: '',
          kind: 'self_serve_outcome',
          outcome: 'helped',
          createdAt: ago(20),
          updatedAt: ago(20),
        }),
        baseMessage(201, 2, 'line_oa', {
          body: 'made up hello from line',
          createdAt: ago(90),
          updatedAt: ago(90),
        }),
        baseMessage(202, 2, 'line_oa', {
          direction: 'outbound',
          body: 'made up line answer',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'line_push',
          delivery_state: 'sent',
          createdAt: ago(85),
          updatedAt: ago(85),
        }),
        baseMessage(301, 3, 'messenger', {
          body: 'made up hello from messenger',
          createdAt: ago(120),
          updatedAt: ago(120),
        }),
        baseMessage(401, 4, 'in_app', {
          provider_message_id: `in_app:${memberId(3)}:made-up-401`,
          body: 'made up thanks',
          createdAt: ago(300),
          updatedAt: ago(300),
        }),
        baseMessage(601, 6, 'in_app', {
          provider_message_id: `in_app:${memberId(5)}:made-up-601`,
          body: 'made up words from a blocked member',
          createdAt: ago(10),
          updatedAt: ago(10),
        }),
        baseMessage(701, 7, 'line_oa', {
          body: 'made up words from a text-linked member',
          createdAt: ago(500),
          updatedAt: ago(500),
        }),
        {
          _id: messageId(901),
          thread_id: threadId(9),
          channel: 'messenger',
          provider_message_id: 'made-up-provider-message-901',
          direction: 'inbound',
          body: 'made up legacy words with no time',
        },
        {
          _id: messageId(903),
          thread_id: threadId(9),
          channel: 'messenger',
          provider_message_id: 'made-up-provider-message-903',
          direction: 'inbound',
          body: 'made up second legacy words with no time',
        },
        baseMessage(902, 9, 'messenger', {
          body: 'made up legacy words with a time',
          kind: null,
          createdAt: ago(700),
          updatedAt: ago(700),
        }),
        baseMessage(1001, 10, 'in_app', {
          provider_message_id: `in_app:${memberId(6)}:made-up-1001`,
          body: 'made up first words',
          createdAt: ago(50),
          updatedAt: ago(50),
        }),
        baseMessage(1002, 10, 'in_app', {
          provider_message_id: `out:${threadId(10)}:made-up-1002`,
          direction: 'outbound',
          body: 'made up first answer',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(40),
          updatedAt: ago(40),
        }),
        baseMessage(1003, 10, 'in_app', {
          provider_message_id: `in_app:${memberId(6)}:made-up-1003`,
          body: 'made up words sent in the same millisecond',
          createdAt: ago(30),
          updatedAt: ago(30),
        }),
        baseMessage(1004, 10, 'in_app', {
          provider_message_id: `out:${threadId(10)}:made-up-1004`,
          direction: 'outbound',
          body: 'made up answer still pending',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'in_app',
          delivery_state: 'pending',
          createdAt: ago(30),
          updatedAt: ago(30),
        }),
        baseMessage(1005, 10, 'in_app', {
          provider_message_id: `out:${threadId(10)}:made-up-1005`,
          direction: 'outbound',
          body: 'made up answer that failed',
          sent_by_admin_id: 'made-up-staff-admin',
          delivery_kind: 'in_app',
          delivery_state: 'failed',
          createdAt: ago(20),
          updatedAt: ago(20),
        }),
        baseMessage(1006, 10, 'in_app', {
          provider_message_id: `in_app:${memberId(6)}:made-up-1006`,
          body: '',
          kind: 'topic',
          topic: 'coupon',
          createdAt: ago(10),
          updatedAt: ago(10),
        }),
        baseMessage(1007, 10, 'in_app', {
          provider_message_id: 'sys:made-up-1007',
          direction: 'outbound',
          body: 'made up system line',
          kind: 'system',
          system_code: 'closed',
          system_vars: { resolved_via: 'staff' },
          delivery_kind: 'in_app',
          createdAt: ago(5),
          updatedAt: ago(5),
        }),
      ];
      for (const m of messages) {
        await seedMessageRow(env.pool, m as never);
      }

      await seedConversionRow(env.pool, {
        _id: conversionId(1),
        user_id: memberId(1),
        conversion_status: 'approved',
        datetime_conversion: ago(60 * 24 * 3),
        createdAt: ago(60 * 24 * 3),
        seq: 1,
      });
      await seedConversionRow(env.pool, {
        _id: conversionId(2),
        user_id: memberId(1),
        conversion_status: 'pending',
        datetime_conversion: ago(60 * 24),
        createdAt: ago(60 * 24),
        seq: 2,
      });
      await seedConversionRow(env.pool, {
        _id: conversionId(3),
        user_id: memberId(7),
        user_id_is_string: true,
        conversion_status: 'rejected',
        datetime_conversion: ago(60 * 24 * 2),
        createdAt: ago(60 * 24 * 2),
        seq: 3,
      });
      await seedConversionRow(env.pool, {
        _id: conversionId(4),
        user_id: memberId(7),
        conversion_status: 'approved',
        datetime_conversion: ago(60 * 24 * 5),
        createdAt: ago(60 * 24 * 5),
        seq: 4,
      });

      await seedMissionOrderRow(env.pool, {
        _id: missingOrderId(1),
        user_id: memberId(1),
        status: 'pending',
      });
      await seedMissionOrderRow(env.pool, {
        _id: missingOrderId(2),
        user_id: memberId(1),
        status: 'under_review',
      });
      await seedMissionOrderRow(env.pool, {
        _id: missingOrderId(4),
        user_id: memberId(7),
        user_id_is_string: true,
        status: 'pending',
      });

      if (includeSnapshotRows) {
        for (const n of [30, 31, 32, 33, 34]) {
          await seedThreadRow(
            env.pool,
            baseThread(n, {
              channel: 'in_app',
              channel_user_id: memberId(n),
              gogocash_user_id: memberId(n),
              linked_how: 'app_session',
              status: 'open',
              last_inbound_at: ago(20),
              last_message_at: ago(20),
            }),
          );
        }
        const TWO_DAYS = 60 * 24 * 2;
        await seedConversionRow(env.pool, {
          _id: conversionId(30),
          user_id: memberId(30),
          conversion_status: 'approved',
          datetime_conversion: ago(TWO_DAYS),
          createdAt: ago(TWO_DAYS + 10),
          seq: 30,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(31),
          user_id: memberId(30),
          conversion_status: 'pending',
          datetime_conversion: ago(TWO_DAYS),
          createdAt: ago(TWO_DAYS),
          seq: 31,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(32),
          user_id: memberId(30),
          conversion_status: 'rejected',
          datetime_conversion: ago(TWO_DAYS + 60),
          createdAt: ago(1),
          seq: 32,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(33),
          user_id: memberId(99),
          conversion_status: 'paid',
          datetime_conversion: ago(60),
          createdAt: ago(60),
          seq: 33,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(34),
          user_id: memberId(30),
          user_id_is_string: true,
          conversion_status: 'paid',
          datetime_conversion: ago(5),
          createdAt: ago(5),
          seq: 34,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(35),
          user_id: memberId(31),
          datetime_conversion: '2026-11-15T03:00:00.000Z',
          createdAt: ago(30),
          seq: 35,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(36),
          user_id: memberId(32),
          conversion_status: null,
          datetime_conversion: null,
          createdAt: ago(TWO_DAYS),
          seq: 36,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(37),
          user_id: memberId(32),
          conversion_status: 'approved',
          createdAt: ago(TWO_DAYS - 60),
          seq: 37,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(38),
          user_id: memberId(33),
          conversion_status: 'approved',
          datetime_conversion: ago(TWO_DAYS * 3),
          createdAt: ago(TWO_DAYS * 3),
          seq: 38,
        });
        await seedConversionRow(env.pool, {
          _id: conversionId(39),
          user_id: memberId(33),
          conversion_status: 'pending',
          datetime_conversion: '2026-11-15T04:00:00.000Z',
          createdAt: ago(60),
          seq: 39,
        });

        const snapshotOrders: Array<{
          n: number;
          owner: string;
          isStr?: boolean;
          status?: string;
        }> = [
          { n: 30, owner: memberId(30), status: 'pending' },
          { n: 31, owner: memberId(30), status: 'under_review' },
          { n: 32, owner: memberId(30), status: 'investigating' },
          { n: 33, owner: memberId(30), status: 'approved' },
          { n: 34, owner: memberId(30), status: 'rejected' },
          { n: 35, owner: memberId(30) },
          { n: 36, owner: memberId(99), status: 'pending' },
          { n: 37, owner: memberId(30), isStr: true, status: 'pending' },
          { n: 38, owner: memberId(34), status: 'approved' },
        ];
        for (const o of snapshotOrders) {
          await seedMissionOrderRow(env.pool, {
            _id: missingOrderId(o.n),
            user_id: o.owner,
            user_id_is_string: o.isStr,
            status: o.status,
          });
        }
      }
    }

    function arrangeStep(name: string): jest.SpyInstance[] {
      const spies: jest.SpyInstance[] = [];
      const rivalUpdate = async (
        threadN: number,
        sqlSet: string,
        values: unknown[] = [],
      ) => {
        await env.pool.query(
          `UPDATE support_threads SET ${sqlSet} WHERE id = $1`,
          [threadId(threadN), ...values],
        );
      };
      const rivalErase = async (threadN: number) => {
        await env.pool.query('DELETE FROM support_threads WHERE id = $1', [
          threadId(threadN),
        ]);
      };

      switch (name) {
        case '34-view-chat-read-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxStoreAdapter.prototype, 'findChat')
              .mockRejectedValueOnce(storeError('chat read')()),
          );
          break;
        case '35-view-message-read-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'listDeliveredMessages',
              )
              .mockRejectedValueOnce(storeError('message read')()),
          );
          break;
        case '36-view-member-scope-read-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'isMemberInMarkets',
              )
              .mockRejectedValueOnce(storeError('member read')()),
          );
          break;
        case '37-paged-message-read-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'listMessagePage',
              )
              .mockRejectedValueOnce(storeError('message page')()),
          );
          break;
        case '42-link-lost-to-a-rival-link': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.linkMember;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'linkMember')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(
                  2,
                  "gogocash_user_id = $2, gogocash_user_id_kind = 'objectid', gogocash_user_id_is_null = NULL, linked_how = $3, linked_how_is_null = NULL",
                  [memberId(5), 'admin'],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '43-link-lost-to-an-erasure': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.linkMember;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'linkMember')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalErase(2);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '46-link-member-read-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'findMemberId',
              )
              .mockRejectedValueOnce(storeError('member read')()),
          );
          break;
        case '47-link-write-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'linkMember')
              .mockRejectedValueOnce(storeError('link write')()),
          );
          break;
        case '52-close-lost-to-a-rival-close': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.closeThread;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'closeThread')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(
                  1,
                  'status = $2, closed_at = $3, closed_at_is_null = NULL, closed_by_admin_id = $4, closed_by_admin_id_is_null = NULL, resolved_via = $5, resolved_via_is_null = NULL',
                  ['closed', ago(1).toISOString(), 'rival-admin', 'staff'],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '54-close-system-line-refused-with-a-code-is-logged':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'insertClosedLine',
              )
              .mockRejectedValueOnce(codedError(121)()),
          );
          break;
        case '55-close-system-line-fails-with-no-code-is-logged':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'insertClosedLine',
              )
              .mockRejectedValueOnce(storeError('message')()),
          );
          break;
        case '56-close-system-line-refused-with-11001-is-logged':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'insertClosedLine',
              )
              .mockRejectedValueOnce(codedError(11001)()),
          );
          break;
        case '57-close-system-line-refused-with-11000-as-text-is-logged':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'insertClosedLine',
              )
              .mockRejectedValueOnce(codedError('11000')()),
          );
          break;
        case '58-close-write-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'closeThread')
              .mockRejectedValueOnce(storeError('close write')()),
          );
          break;
        case '59-close-read-again-after-a-lost-race-fails': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.closeThread;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'closeThread')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(1, 'status = $2, closed_at = $3', [
                  'closed',
                  ago(1).toISOString(),
                ]);
                return orig.apply(this, args);
              }),
            jest
              .spyOn(PostgresSupportInboxStoreAdapter.prototype, 'findChat')
              .mockRejectedValueOnce(storeError('read again')()),
          );
          break;
        }
        case '63-mark-read-keeps-a-later-read-time': {
          const orig =
            PostgresSupportInboxThreadAdapter.prototype.markStaffRead;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'markStaffRead',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(1, 'staff_last_read_at = $2', [
                  ago(-5).toISOString(),
                ]);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '65-mark-read-write-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'markStaffRead',
              )
              .mockRejectedValueOnce(storeError('read write')()),
          );
          break;
        case '66-mark-read-lost-to-an-erasure-still-answers': {
          const orig =
            PostgresSupportInboxThreadAdapter.prototype.markStaffRead;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'markStaffRead',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalErase(1);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '76-mute-write-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'setMuteUntil',
              )
              .mockRejectedValueOnce(storeError('mute write')()),
          );
          break;
        case '77-mute-after-a-rival-mute-writes-its-own-time': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.setMuteUntil;
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'setMuteUntil',
              )
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(
                  1,
                  'support_blocked_until = $2, support_blocked_until_is_null = NULL',
                  [inDays(3)],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '87-mark-unread-lost-to-an-erasure-is-404': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.setTeamFlag;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setTeamFlag')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalErase(1);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '88-follow-set-first-by-another-admin-changes-nothing': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.setTeamFlag;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setTeamFlag')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(
                  1,
                  'staff_following = $2, staff_following_is_null = NULL',
                  [true],
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '89-team-flag-write-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setTeamFlag')
              .mockRejectedValueOnce(storeError('flag write')()),
          );
          break;
        case '90-team-flag-chat-count-fails': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.setTeamFlag;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setTeamFlag')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(1, 'staff_alerts_muted = $2', [true]);
                return orig.apply(this, args);
              }),
            jest
              .spyOn(
                PostgresSupportInboxThreadAdapter.prototype,
                'threadExists',
              )
              .mockRejectedValueOnce(storeError('chat count')()),
          );
          break;
        }
        case '95-block-lost-to-an-erasure-is-404': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.setBlock;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setBlock')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalErase(1);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '96-block-write-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'setBlock')
              .mockRejectedValueOnce(storeError('block write')()),
          );
          break;
        case '100-unblock-lost-to-an-erasure-is-404': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.clearBlock;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'clearBlock')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalErase(6);
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '101-unblock-write-fails':
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'clearBlock')
              .mockRejectedValueOnce(storeError('unblock write')()),
          );
          break;
        case '102-unblock-lifted-first-by-another-admin-changes-nothing': {
          const orig = PostgresSupportInboxThreadAdapter.prototype.clearBlock;
          spies.push(
            jest
              .spyOn(PostgresSupportInboxThreadAdapter.prototype, 'clearBlock')
              .mockImplementationOnce(async function (
                this: PostgresSupportInboxThreadAdapter,
                ...args
              ) {
                await rivalUpdate(
                  6,
                  'support_block_present = NULL, support_block_is_null = TRUE, support_block_reason = NULL, support_block_at = NULL, support_block_by_admin_id = NULL, support_block_by_label = NULL',
                );
                return orig.apply(this, args);
              }),
          );
          break;
        }
        case '110-view-snapshot-conversion-read-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxMemberRecordsAdapter.prototype,
                'findLatestConversion',
              )
              .mockRejectedValueOnce(storeError('conversion read')()),
          );
          break;
        case '111-view-snapshot-missing-order-count-fails':
          spies.push(
            jest
              .spyOn(
                PostgresSupportInboxMemberRecordsAdapter.prototype,
                'countOpenClaims',
              )
              .mockRejectedValueOnce(storeError('claims count')()),
          );
          break;
        default:
          break;
      }

      return spies;
    }

    beforeAll(async () => {
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';
      env = await startSupportRecordedPgEnv('support_inbox_thread_rec');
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
      delete process.env.JWT_ADMIN_SECRET;
      try {
        assertAllStepsReplayed(RECORDINGS_DIR, replayed);
      } finally {
        if (app) await app.close();
        await env?.close();
      }
    });

    it.each(STEP_NAMES)('%s', async (name) => {
      const includeSnapshot =
        name.startsWith('105-') ||
        name.startsWith('106-') ||
        name.startsWith('107-') ||
        name.startsWith('108-') ||
        name.startsWith('109-') ||
        name.startsWith('110-') ||
        name.startsWith('111-');
      await seedWorld(includeSnapshot);
      g.__threadPgIdCounter = 0;
      g.__threadPgUuidCounter = 0;
      actor.current.sub = `recorder-admin-${name.slice(0, 2)}`;
      actor.current.scope = SCOPE_OVERRIDES[name] ?? { kind: 'hq' };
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
        actor.current.sub = 'recorder-admin';
        actor.current.scope = { kind: 'hq' };
      }
    });
  },
);
