import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { NotificationCampaignModule } from './notification-campaign.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6400 Part 6: what a client sees from `GET /admin/emails/counts`, recorded
 * on the code before the counts service went behind the data-access layer.
 * The real module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock (15 Nov 2026, 12:00
 * Bangkok) and stubbed admin guards. The steps run in order: the refusals
 * come before either index exists, the skip counter is read only after its
 * unique key is built, and the last step moves the clock to a window that
 * holds no rows. Rows sit on both sides of every window edge, so the
 * Bangkok-day bucketing of the window and of the skip days is pinned.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    NotificationCampaignModule,
  ],
})
class AdminEmailCountsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// Bangkok 00:00 on 17 Oct 2026: the window's first instant at the frozen clock.
const FROM = new Date('2026-10-16T17:00:00.000Z');
const NOW = new Date('2026-11-15T05:00:00.000Z');
const ms = (date: Date, delta: number) => new Date(date.getTime() + delta);
const at = (iso: string) => new Date(iso);

let key = 0;
const member = (
  event_key: string,
  channel: string,
  status: string,
  createdAt: Date,
  extra: Record<string, unknown> = {},
) => ({
  user_id: new Types.ObjectId(),
  event_key,
  channel,
  idempotency_key: `recorded-${(key += 1)}`,
  status,
  createdAt,
  updatedAt: createdAt,
  ...(status === 'sent' ? { sent_at: ms(createdAt, 3_000) } : {}),
  ...extra,
});
const ops = (
  event_key: string,
  status: string,
  createdAt: Date,
  extra: Record<string, unknown> = {},
) => ({
  event_key,
  recipient: 'ops-mailbox@example.com',
  channel: 'email',
  idempotency_key: `recorded-ops-${(key += 1)}`,
  status,
  createdAt,
  updatedAt: createdAt,
  ...(status === 'sent' ? { sent_at: ms(createdAt, 3_000) } : {}),
  ...extra,
});
const skip = (
  day: string,
  event_key: string,
  channel: string,
  reason: string,
  count: number,
) => ({ day, event_key, channel, reason, count });

const get: RecordedRequest = { method: 'GET', path: '/admin/emails/counts' };
const admin = { ...RECORDED_HQ_ADMIN } as Record<string, unknown>;

describeLocalMongo('admin email counts, recorded responses (#6400)', () => {
  const { replay, connection } = useRecordedApp(
    'admin-email-counts',
    baseMongoUri!,
    {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AdminEmailCountsRecordedModule,
      ],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
      ],
      user: admin,
      env: {
        CRON_ENABLED: undefined,
        NOTIFICATION_CAMPAIGNS_ENABLED: undefined,
      },
    },
  );

  beforeAll(async () => {
    await connection()
      .collection('notificationdeliveries')
      .insertMany([
        member('withdrawal.paid', 'email', 'sent', FROM),
        member('withdrawal.paid', 'email', 'sent', ms(FROM, -1)),
        member('withdrawal.paid', 'email', 'sent', at('2026-11-10T03:00:00Z')),
        member('withdrawal.paid', 'email', 'sent', ms(NOW, -1)),
        member('withdrawal.paid', 'email', 'sent', NOW),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          at('2026-10-20T05:00:00Z'),
          {
            provider_error_kind: 'rate_limited',
          },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          at('2026-10-21T05:00:00Z'),
          {
            provider_error_kind: 'rate_limited',
          },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          at('2026-10-22T05:00:00Z'),
          {
            provider_error_kind: 'network',
          },
        ),
        member(
          'withdrawal.paid',
          'email',
          'failed',
          at('2026-10-23T05:00:00Z'),
        ),
        member(
          'withdrawal.paid',
          'email',
          'claimed',
          at('2026-11-01T05:00:00Z'),
        ),
        member(
          'withdrawal.paid',
          'email',
          'queued',
          at('2026-11-01T06:00:00Z'),
        ),
        member('withdrawal.paid', 'push', 'sent', at('2026-10-24T05:00:00Z')),
        member('withdrawal.paid', 'push', 'failed', at('2026-10-25T05:00:00Z')),
        ...[1, 2, 3].map((day) =>
          member(
            'withdrawal.paid',
            'in_app',
            'sent',
            at(`2026-10-2${day}T06:00:00Z`),
          ),
        ),
        member('withdrawal.paid', 'fax', 'sent', at('2026-11-02T05:00:00Z')),
        member(
          'security.new_sign_in',
          'email',
          'sent',
          at('2026-10-30T08:00:00Z'),
        ),
        member('security.new_sign_in', 'email', 'sent', ms(FROM, -86_400_000)),
        member('account.welcome', 'email', 'sent', at('2026-11-03T08:00:00Z')),
        member('account.welcome', 'in_app', 'sent', at('2026-11-03T08:00:01Z')),
        member('unknown.event', 'email', 'sent', at('2026-11-02T05:00:00Z')),
      ]);
    await connection()
      .collection('opsalertdeliveries')
      .insertMany([
        ops('ops.withdrawal.sla_due', 'sent', ms(FROM, 3_600_000)),
        ops('ops.withdrawal.sla_due', 'sent', at('2026-11-05T01:00:00Z')),
        ops('ops.withdrawal.sla_due', 'sent', ms(FROM, -1)),
        ops('ops.withdrawal.sla_due', 'failed', at('2026-11-05T02:00:00Z'), {
          provider_error_kind: 'rejected',
        }),
        ops('ops.withdrawal.sla_due', 'claimed', at('2026-11-05T03:00:00Z')),
        ops('not.a.key', 'sent', at('2026-11-05T01:00:00Z')),
      ]);
    await connection()
      .collection('notification_skip_counts')
      .insertMany([
        skip('2026-10-16', 'withdrawal.paid', 'email', 'opted_out', 9),
        skip('2026-10-17', 'withdrawal.paid', 'email', 'opted_out', 3),
        skip('2026-11-01', 'withdrawal.paid', 'email', 'opted_out', 2),
        skip('2026-11-01', 'withdrawal.paid', 'email', 'duplicate', 1),
        skip('2026-11-02', 'withdrawal.paid', 'push', 'channel_off', 4),
        skip('2026-11-15', 'ops.withdrawal.sla_due', 'email', 'duplicate', 5),
        skip('2026-11-16', 'withdrawal.paid', 'email', 'opted_out', 7),
        skip('2026-11-03', 'withdrawal.paid', 'in_app', 'opted_out', 6),
        skip('2026-11-03', 'withdrawal.paid', 'email', 'made_up_reason', 6),
        skip('2026-11-03', 'unknown.event', 'email', 'opted_out', 6),
      ]);
  });

  it('01-country-scope-refused', async () => {
    admin.scope = { kind: 'country', countryCodes: ['TH'] };
    await replay('01-country-scope-refused', get);
    admin.scope = RECORDED_HQ_ADMIN.scope;
  });

  it('02-count-index-not-built-refused', () =>
    replay('02-count-index-not-built-refused', get));

  it('03-counts-without-skip-counter', async () => {
    await connection()
      .collection('notificationdeliveries')
      .createIndex(
        { event_key: 1, channel: 1, createdAt: -1 },
        { name: 'event_key_1_channel_1_createdAt_-1' },
      );
    await replay('03-counts-without-skip-counter', get);
  });

  it('04-counts-with-skip-counter', async () => {
    await connection()
      .collection('notification_skip_counts')
      .createIndex(
        { day: 1, event_key: 1, channel: 1, reason: 1 },
        { name: 'notification_skip_count_unique_v1', unique: true },
      );
    await replay('04-counts-with-skip-counter', get);
  });

  it('05-window-holding-no-rows', async () => {
    jest.setSystemTime(at('2027-06-01T05:00:00Z'));
    await replay('05-window-holding-no-rows', get);
    jest.setSystemTime(NOW);
  });
});
