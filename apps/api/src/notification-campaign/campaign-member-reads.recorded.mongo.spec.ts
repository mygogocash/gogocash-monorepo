import path from 'node:path';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { CountriesService } from 'src/countries/countries.service';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { exactCommandLog } from '../offer/testing/exact-command-log';

import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';
import { NotificationCampaignModule } from './notification-campaign.module';
import { CampaignRecipient } from './schemas/campaign-recipient.schema';

/**
 * #6400 Part 24b, PR A: the five member and admin reads the campaign module
 * still sends on the `User` and `UserAdmin` models, recorded on the code
 * before they move behind the data-access layer.
 *
 *  - `AdminEmailsService.listMembers`: the deliverable member aggregation
 *    (`GET /admin/emails/members`);
 *  - `AdminEmailsService.opsRouting`: the admin roster read
 *    (`GET /admin/emails/ops-routing`);
 *  - `CampaignUpdatesService.resolveLocale`: the member's stored locale
 *    (`GET /notifications/updates` and `/summary`);
 *  - `CampaignOutboxConsumerService.readPage` and `emailEligibleById`: one
 *    audience page and the email rows of its opted-in members, through
 *    `drainOne` (no route; the `calls/` folder).
 *
 * Each step records the answer and every driver command sent to `users` and
 * `useradmins`, twice: summarised (`commands`) and whole, in the order the
 * keys were sent (`exact`). The summary drops the driver's sort `Map`, so the
 * exact log is what pins the audience page's `{ _id: 1 }` sort, its limit and
 * every other option. The move must send the same reads, call for call. The real
 * module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock (15 Nov 2026, 12:00
 * Bangkok), stubbed guards and an email stand-in that records what would be
 * sent. Admin-email fixtures sit in TH and VN; the consumer's members sit in
 * MY, so neither set reaches the other's reads. All values are synthetic.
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
class CampaignMemberReadsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['users', 'useradmins'];
const PAST = new Date('2026-11-15T04:00:00.000Z');

const oid = (prefix: string, n: number) =>
  new Types.ObjectId(`${prefix}${String(n).padStart(18, '0')}`);
const member = (n: number) => oid('64b201', n);
const consumerMember = (n: number) => oid('64b202', n);
const campaignOid = (n: number) => oid('64b203', n);
const adminOid = (n: number) => oid('64b204', n);
const outboxOid = (n: number) => oid('64b205', n);

/** A member who can receive email: verified, a string address, opted in. */
const deliverable = (
  n: number,
  market: string,
  extra: Record<string, unknown> = {},
) => ({
  _id: member(n),
  id_firebase: `recorded-${market.toLowerCase()}-${n}`,
  email: `member-${n}@example.com`,
  email_verified: true,
  market,
  anonymized_at: null,
  ...extra,
});

const ADMIN_EMAIL_MEMBERS = [
  deliverable(1, 'TH', { country: 'TH', membership_tier: 'gogopass' }),
  // Optional columns absent: the row leaves them out.
  deliverable(2, 'TH'),
  deliverable(3, 'TH', { country: 'LA', membership_tier: 'standard' }),
  deliverable(4, 'TH', { country: 'TH', membership_tier: 'gogopass' }),
  // Opted out, or no preference row at all.
  deliverable(5, 'TH', { country: 'TH' }),
  deliverable(6, 'TH', { country: 'TH' }),
  // Not deliverable: unverified, an empty address, an address that is not a
  // string, no address, disabled, erased.
  deliverable(7, 'TH', { email_verified: false }),
  deliverable(8, 'TH', { email: '' }),
  deliverable(9, 'TH', { email: 12345 }),
  deliverable(10, 'TH', { email: undefined }),
  deliverable(11, 'TH', { disabled: true }),
  deliverable(12, 'TH', { anonymized_at: PAST }),
  // Disabled false is still in the audience.
  deliverable(13, 'TH', { disabled: false, membership_tier: 'gogopass' }),
  // Another market.
  deliverable(14, 'VN', { country: 'VN', membership_tier: 'gogopass' }),
  deliverable(15, 'VN', { country: 'VN' }),
].map((row) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  ),
);

const preference = (userId: Types.ObjectId, emailEnabled: boolean) => ({
  user_id: userId,
  email_enabled: emailEnabled,
  push_enabled: false,
});

const ADMIN_EMAIL_PREFERENCES = [
  preference(member(1), true),
  preference(member(2), true),
  preference(member(3), true),
  preference(member(4), true),
  preference(member(5), false),
  preference(member(7), true),
  preference(member(8), true),
  preference(member(9), true),
  preference(member(10), true),
  preference(member(11), true),
  preference(member(12), true),
  preference(member(13), true),
  preference(member(14), true),
  preference(member(15), true),
];

const roster = (n: number, role: string, email?: unknown) => ({
  _id: adminOid(n),
  username: `recorded-admin-${n}`,
  role,
  ...(email === undefined ? {} : { email }),
});

const ADMINS = [
  roster(1, 'superadmin', 'super-one@example.com'),
  roster(2, 'super_admin', 'super-two@example.com'),
  roster(3, 'approver', 'approver@example.com'),
  roster(4, 'admin', 'admin@example.com'),
  roster(5, 'accountant', 'accountant@example.com'),
  // Not routed: a viewer and a custom role.
  roster(6, 'viewer', 'viewer@example.com'),
  roster(7, 'marketing', 'marketing@example.com'),
  // The same address in another case: listed once, first one wins.
  roster(8, 'admin', 'APPROVER@example.com'),
  // Not an address, padded, missing, not a string.
  roster(9, 'admin', 'not-an-email'),
  roster(10, 'accountant', '  padded@example.com  '),
  roster(11, 'approver'),
  roster(12, 'admin', 42),
];

// The consumer's audience: market MY, country MY, tier gogopass.
const consumer = (n: number, extra: Record<string, unknown> = {}) => ({
  _id: consumerMember(n),
  id_firebase: `recorded-consumer-${n}`,
  email: `consumer-${n}@example.com`,
  email_verified: true,
  market: 'MY',
  country: 'MY',
  membership_tier: 'gogopass',
  anonymized_at: null,
  ...extra,
});

const CONSUMER_MEMBERS = [
  consumer(1, { locale: 'th' }),
  consumer(2, { locale: 'vi' }),
  // An unknown stored locale and no locale: English.
  consumer(3, { locale: 'fr' }),
  consumer(4),
  // In the audience, opted in, but not deliverable.
  consumer(5, { email_verified: false }),
  consumer(6, { email: '   ' }),
  // In the audience, not opted in.
  consumer(7, { locale: 'th' }),
  // Outside the audience: another tier, another country, disabled, erased.
  consumer(8, { membership_tier: 'standard' }),
  consumer(9, { country: 'SG' }),
  consumer(10, { disabled: true }),
  consumer(11, { anonymized_at: PAST }),
  consumer(12, { locale: 'vi' }),
  // The one member of another tier, with no preference row.
  consumer(13, { membership_tier: 'basic' }),
];

const CONSUMER_PREFERENCES = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12].map((n) =>
  preference(consumerMember(n), true),
);

const COPY = {
  en: { title: 'Recorded EN title', body: 'Recorded EN body' },
  th: { title: 'Recorded TH title', body: 'Recorded TH body' },
  vi: { title: 'Recorded VI title', body: 'Recorded VI body' },
};

const campaignRow = (
  n: number,
  audience: Record<string, unknown>,
  channels: string[] = ['email'],
) => ({
  _id: campaignOid(n),
  name: `Recorded campaign ${n}`,
  market: 'MY',
  status: 'sending',
  send_token: `recorded-send-${n}`,
  category: 'service',
  channels,
  copy: COPY,
  audience,
  path: '/wallet',
  createdAt: PAST,
  updatedAt: PAST,
});

const AUDIENCE = { countries: ['MY'], membership_tiers: ['gogopass'] };

const outboxRow = (n: number, cursorAfter?: string) => ({
  _id: outboxOid(n),
  campaign_id: campaignOid(n),
  send_token: `recorded-send-${n}`,
  batch_number: cursorAfter === undefined ? 1 : 2,
  ...(cursorAfter === undefined ? {} : { cursor_after: cursorAfter }),
  idempotency_key: `${campaignOid(n).toHexString()}:recorded-send-${n}:${
    cursorAfter ?? 'start'
  }`,
  status: 'retryable',
  attempts: 0,
  available_at: PAST,
  createdAt: PAST,
  updatedAt: PAST,
});

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };
function as(identity: Record<string, unknown>): void {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, identity);
}
const asAdmin = (scope: Record<string, unknown> = { kind: 'hq' }) =>
  as({ ...RECORDED_HQ_ADMIN, scope });
const asMember = (id: Types.ObjectId | string) => as({ sub: String(id) });

const get = (pathAndQuery: string): RecordedRequest => ({
  method: 'GET',
  path: pathAndQuery,
});

describeLocalMongo('campaign member reads, recorded (#6400 Part 24b)', () => {
  jest.setTimeout(60_000);
  const sent = callLog();
  const emailStandIn = {
    sendEmail: async (input: {
      to: string;
      subject: string;
      tags?: Record<string, string>;
    }) => {
      sent.record({ to: input.to, subject: input.subject, tags: input.tags });
      return { id: 'recorded-email' };
    },
  };

  const connRef = () => connection();
  const { replay, connection, nestApp } = useRecordedApp(
    'campaign-member-reads',
    baseMongoUri!,
    {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        CampaignMemberReadsRecordedModule,
      ],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
      ],
      user: caller,
      env: {
        CAMPAIGN_INBOX_ENABLED: '1',
        CRON_ENABLED: undefined,
        NOTIFICATION_CAMPAIGNS_ENABLED: undefined,
        // Pinned, so `shared_mailbox_configured` never follows the desk's env.
        OPS_ALERT_EMAIL: 'ops-mailbox@example.com',
      },
      mongo: { monitorCommands: true },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      providers: [[EmailService, emailStandIn]],
      effects: {
        commands: mongoCommandLog(connRef, WATCHED),
        exact: exactCommandLog(connRef, WATCHED),
      },
    },
  );

  const callRecordings = path.join(
    __dirname,
    '../test-support/recorded/campaign-member-reads/calls',
  );
  const replayCall = recordedServiceCalls(callRecordings, {
    effects: {
      commands: mongoCommandLog(connRef, WATCHED),
      exact: exactCommandLog(connRef, WATCHED),
      emails: sent.source,
    },
  });

  let consumerService: CampaignOutboxConsumerService;

  beforeAll(async () => {
    consumerService = nestApp().get(CampaignOutboxConsumerService);
    await connection()
      .collection('users')
      .insertMany([
        ...ADMIN_EMAIL_MEMBERS,
        ...CONSUMER_MEMBERS,
        { _id: member(20), id_firebase: 'recorded-locale-th', locale: 'th' },
        { _id: member(21), id_firebase: 'recorded-locale-fr', locale: 'fr' },
        { _id: member(22), id_firebase: 'recorded-locale-none' },
      ]);
    await connection()
      .collection('notificationpreferences')
      .insertMany([...ADMIN_EMAIL_PREFERENCES, ...CONSUMER_PREFERENCES]);
    await connection().collection('useradmins').insertMany(ADMINS);
    await connection()
      .collection('notification_campaigns')
      .insertMany([
        campaignRow(1, AUDIENCE),
        campaignRow(2, AUDIENCE),
        campaignRow(3, AUDIENCE),
        campaignRow(4, { countries: ['MY'], membership_tiers: ['basic'] }),
        campaignRow(5, { countries: ['ZZ'] }),
      ]);
    // The (campaign, member) claim needs its unique index, as in production.
    await connection().model(CampaignRecipient.name).createIndexes();
  });

  afterAll(() => {
    expect(replayCall.unreplayed()).toEqual([]);
  });

  describe('admin emails', () => {
    beforeEach(() => asAdmin());

    it('01-members-hq-default-th', () =>
      replay('01-members-hq-default-th', get('/admin/emails/members')));

    it('02-members-limit-2-page-2', () =>
      replay(
        '02-members-limit-2-page-2',
        get('/admin/emails/members?page=2&limit=2'),
      ));

    it('03-members-market-vn', () =>
      replay('03-members-market-vn', get('/admin/emails/members?market=VN')));

    it('04-members-page-past-the-end', () =>
      replay(
        '04-members-page-past-the-end',
        get('/admin/emails/members?page=9&limit=2'),
      ));

    it('05-members-limit-above-max-and-bad-page', () =>
      replay(
        '05-members-limit-above-max-and-bad-page',
        get('/admin/emails/members?page=0&limit=500'),
      ));

    it('06-members-country-admin-defaults-to-own-market', () => {
      asAdmin({ kind: 'country', countryCodes: ['VN'] });
      return replay(
        '06-members-country-admin-defaults-to-own-market',
        get('/admin/emails/members'),
      );
    });

    it('07-members-country-admin-out-of-scope-refused', () => {
      asAdmin({ kind: 'country', countryCodes: ['TH'] });
      return replay(
        '07-members-country-admin-out-of-scope-refused',
        get('/admin/emails/members?market=VN'),
      );
    });

    it('08-members-unregistered-market-refused', () =>
      replay(
        '08-members-unregistered-market-refused',
        get('/admin/emails/members?market=ZZ'),
      ));

    it('09-ops-routing', () =>
      replay('09-ops-routing', get('/admin/emails/ops-routing')));
  });

  describe('campaign updates locale', () => {
    it('10-updates-list-stored-locale', () => {
      asMember(member(20));
      return replay(
        '10-updates-list-stored-locale',
        get('/notifications/updates'),
      );
    });

    it('11-updates-list-requested-locale-skips-the-read', () => {
      asMember(member(20));
      return replay(
        '11-updates-list-requested-locale-skips-the-read',
        get('/notifications/updates?locale=vi'),
      );
    });

    it('12-updates-summary-unknown-stored-locale', () => {
      asMember(member(21));
      return replay(
        '12-updates-summary-unknown-stored-locale',
        get('/notifications/updates/summary'),
      );
    });

    it('13-updates-summary-member-without-locale', () => {
      asMember(member(22));
      return replay(
        '13-updates-summary-member-without-locale',
        get('/notifications/updates/summary'),
      );
    });

    it('14-updates-summary-member-without-row', () => {
      asMember(member(23));
      return replay(
        '14-updates-summary-member-without-row',
        get('/notifications/updates/summary'),
      );
    });
  });

  describe('campaign outbox consumer', () => {
    const drain = (name: string, row: Record<string, unknown>): Promise<void> =>
      replayCall(
        name,
        { method: 'drainOne', outbox: row },
        () => consumerService.drainOne(new Date()),
        async () => {
          await connection().collection('campaign_outbox').insertOne(row);
        },
      );

    it('c01-first-page-reads-audience-and-email-rows', () =>
      drain('c01-first-page-reads-audience-and-email-rows', outboxRow(1)));

    it('c02-resumed-page-reads-after-the-cursor', () =>
      drain(
        'c02-resumed-page-reads-after-the-cursor',
        outboxRow(2, consumerMember(2).toHexString()),
      ));

    it('c03-cursor-not-an-object-id-reads-from-the-start', () =>
      drain(
        'c03-cursor-not-an-object-id-reads-from-the-start',
        outboxRow(3, 'not-an-object-id'),
      ));

    it('c04-no-opted-in-member-skips-the-email-read', () =>
      drain('c04-no-opted-in-member-skips-the-email-read', outboxRow(4)));

    it('c05-empty-audience-finishes-the-campaign', () =>
      drain('c05-empty-audience-finishes-the-campaign', outboxRow(5)));
  });
});
